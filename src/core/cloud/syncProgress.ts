import { getDb, kvGet, kvSet, type SessionRecord } from '../progress/db';
import { estimateDifficulty } from '../score/difficulty';
import type { Settings } from '../settings';
import { getSupabase } from './client';

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Two-way sync between local Dexie (IndexedDB) and Supabase Postgres.
 * Local-first: audio/judge/practice never wait on network; sync runs in the background.
 */
export async function syncAllProgress(userId: string, username: string): Promise<{ pushed: number; pulled: number }> {
  const sb = getSupabase();
  if (!sb) return { pushed: 0, pulled: 0 };
  const db = getDb();
  let pushed = 0;
  let pulled = 0;

  // 1. Ensure all local sessions have a stable syncId
  const localSessions = await db.sessions.toArray();
  for (const s of localSessions) {
    if (!s.syncId && s.id !== undefined) {
      s.syncId = makeUuid();
      await db.sessions.update(s.id, { syncId: s.syncId });
    }
  }

  // 2. Push local user scores (imported/created locally)
  const localScores = await db.scores.where('builtIn').equals(0).toArray();
  if (localScores.length > 0) {
    const rows = localScores.map((s) => ({
      id: s.id,
      owner_id: userId,
      owner_username: username,
      title: s.title,
      composer: s.composer ?? null,
      difficulty: s.difficulty ?? estimateDifficulty(s.score).level,
      source_format: s.score.source ?? 'json',
      score_json: s.score,
    }));
    const { error } = await sb.from('scores').upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
    if (!error) pushed += rows.length;
  }

  // 3. Push sessions (idempotent on syncId)
  if (localSessions.length > 0) {
    const rows = localSessions
      .filter((s) => !!s.syncId)
      .map((s) => ({
        id: s.syncId!,
        user_id: userId,
        score_id: s.scoreId,
        score_title: s.scoreTitle,
        started_at: s.startedAt,
        duration_sec: s.durationSec,
        mode: s.mode,
        hands: s.hands,
        tempo_factor: s.tempoFactor,
        source: s.source,
        accuracy: s.accuracy,
        timing: s.timing,
        dynamics: s.dynamics,
        stars: s.stars,
        notes_played: s.notesPlayed,
        skills: s.skills ?? null,
      }));
    if (rows.length > 0) {
      const { error } = await sb.from('practice_sessions').upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (!error) pushed += rows.length;
    }
  }

  // 4. Push measureStats, reviews, lessons, daily, settings
  const localStats = await db.measureStats.toArray();
  if (localStats.length > 0) {
    await sb.from('measure_stats').upsert(
      localStats.map((m) => ({
        user_id: userId,
        score_id: m.scoreId,
        measure: m.measure,
        attempts: m.attempts,
        mastery: m.mastery,
        last_accuracy: m.lastAccuracy,
        updated_at: m.updatedAt,
      })),
      { onConflict: 'user_id,score_id,measure' },
    );
  }

  const localReviews = await db.reviews.toArray();
  if (localReviews.length > 0) {
    await sb.from('reviews').upsert(
      localReviews.map((r) => ({
        user_id: userId,
        id: r.id,
        score_id: r.scoreId,
        score_title: r.scoreTitle,
        start_measure: r.startMeasure,
        end_measure: r.endMeasure,
        tempo_factor: r.tempoFactor,
        easiness: r.easiness,
        interval: r.interval,
        repetitions: r.repetitions,
        due: r.due,
        created_at: r.createdAt,
        deleted_at: null,
      })),
      { onConflict: 'user_id,id' },
    );
  }

  const localLessons = await db.lessons.toArray();
  if (localLessons.length > 0) {
    await sb.from('lessons').upsert(
      localLessons.map((l) => ({
        user_id: userId,
        lesson_id: l.lessonId,
        stars: l.stars,
        completed_at: l.completedAt ?? null,
      })),
      { onConflict: 'user_id,lesson_id' },
    );
  }

  const localDaily = await db.daily.toArray();
  const { data: remoteDaily } = await sb.from('daily_practice').select('date, seconds').eq('user_id', userId);
  const remoteDailyMap = new Map<string, number>((remoteDaily ?? []).map((d) => [d.date as string, Number(d.seconds)]));
  if (localDaily.length > 0) {
    const mergedDaily = localDaily.map((d) => ({
      user_id: userId,
      date: d.date,
      seconds: Math.max(d.seconds, remoteDailyMap.get(d.date) ?? 0),
    }));
    await sb.from('daily_practice').upsert(mergedDaily, { onConflict: 'user_id,date' });
  }

  const localSettings = await kvGet<Settings>('settings');
  if (localSettings) {
    await sb.from('user_settings').upsert(
      { user_id: userId, settings: localSettings, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' },
    );
  }

  // 5. Pull remote data -> Dexie
  const { data: remoteScores } = await sb
    .from('scores')
    .select('id, title, composer, difficulty, score_json, updated_at, deleted_at')
    .eq('owner_id', userId);

  if (remoteScores) {
    for (const rs of remoteScores) {
      if (rs.deleted_at) {
        await db.scores.delete(rs.id as string);
      } else if (rs.score_json) {
        await db.scores.put({
          id: rs.id as string,
          title: rs.title as string,
          composer: (rs.composer as string | null) ?? undefined,
          builtIn: 0,
          addedAt: new Date(rs.updated_at as string).getTime() || Date.now(),
          difficulty: Number(rs.difficulty) || 1,
          score: rs.score_json as never,
        });
        pulled++;
      }
    }
  }

  const { data: remoteSessions } = await sb
    .from('practice_sessions')
    .select('*')
    .eq('user_id', userId);

  if (remoteSessions) {
    const existingSyncIds = new Set(localSessions.map((s) => s.syncId).filter(Boolean));
    const toAdd: SessionRecord[] = [];
    for (const s of remoteSessions) {
      if (existingSyncIds.has(s.id as string)) continue;
      toAdd.push({
        syncId: s.id as string,
        scoreId: s.score_id as string,
        scoreTitle: s.score_title as string,
        startedAt: Number(s.started_at),
        durationSec: Number(s.duration_sec),
        mode: s.mode as string,
        hands: s.hands as string,
        tempoFactor: Number(s.tempo_factor),
        source: s.source as string,
        accuracy: Number(s.accuracy),
        timing: Number(s.timing),
        dynamics: s.dynamics === null ? null : Number(s.dynamics),
        stars: Number(s.stars),
        notesPlayed: Number(s.notes_played),
        skills: (s.skills as SessionRecord['skills']) ?? undefined,
      });
    }
    if (toAdd.length > 0) {
      await db.sessions.bulkAdd(toAdd);
      pulled += toAdd.length;
    }
  }

  const { data: remoteStats } = await sb.from('measure_stats').select('*').eq('user_id', userId);
  if (remoteStats) {
    for (const m of remoteStats) {
      const prev = await db.measureStats.get([m.score_id as string, Number(m.measure)]);
      if (!prev || prev.updatedAt < Number(m.updated_at)) {
        await db.measureStats.put({
          scoreId: m.score_id as string,
          measure: Number(m.measure),
          attempts: Number(m.attempts),
          mastery: Number(m.mastery),
          lastAccuracy: Number(m.last_accuracy),
          updatedAt: Number(m.updated_at),
        });
      }
    }
  }

  const { data: remoteReviews } = await sb.from('reviews').select('*').eq('user_id', userId);
  if (remoteReviews) {
    for (const r of remoteReviews) {
      if (r.deleted_at) {
        await db.reviews.delete(r.id as string);
      } else {
        await db.reviews.put({
          id: r.id as string,
          scoreId: r.score_id as string,
          scoreTitle: r.score_title as string,
          startMeasure: Number(r.start_measure),
          endMeasure: Number(r.end_measure),
          tempoFactor: Number(r.tempo_factor),
          easiness: Number(r.easiness),
          interval: Number(r.interval),
          repetitions: Number(r.repetitions),
          due: Number(r.due),
          createdAt: Number(r.created_at),
        });
      }
    }
  }

  const { data: remoteLessons } = await sb.from('lessons').select('*').eq('user_id', userId);
  if (remoteLessons) {
    for (const l of remoteLessons) {
      const prev = await db.lessons.get(l.lesson_id as string);
      if (!prev || prev.stars < Number(l.stars)) {
        await db.lessons.put({
          lessonId: l.lesson_id as string,
          stars: Number(l.stars),
          completedAt: l.completed_at ? Number(l.completed_at) : undefined,
        });
      }
    }
  }

  if (remoteDaily) {
    for (const d of remoteDaily) {
      const prev = await db.daily.get(d.date as string);
      const sec = Math.max(prev?.seconds ?? 0, Number(d.seconds));
      await db.daily.put({ date: d.date as string, seconds: sec });
    }
  }

  if (!localSettings) {
    const { data: rs } = await sb.from('user_settings').select('settings').eq('user_id', userId).maybeSingle();
    if (rs?.settings) await kvSet('settings', rs.settings);
  }

  return { pushed, pulled };
}

/** Clears user-owned tables from Dexie on explicit sign out (keeps device calibration & takes). */
export async function clearLocalUserData(): Promise<void> {
  const db = getDb();
  await db.transaction('rw', [db.scores, db.sessions, db.measureStats, db.reviews, db.lessons, db.daily], async () => {
    await db.scores.where('builtIn').equals(0).delete();
    await db.sessions.clear();
    await db.measureStats.clear();
    await db.reviews.clear();
    await db.lessons.clear();
    await db.daily.clear();
  });
}

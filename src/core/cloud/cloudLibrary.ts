import type { Score } from '../types';
import { estimateDifficulty } from '../score/difficulty';
import { getSupabase } from './client';

export type ScoreVisibility = 'private' | 'pending' | 'public' | 'curated' | 'rejected';

export interface CloudScoreEntry {
  id: string;
  ownerId: string;
  ownerUsername: string;
  title: string;
  composer?: string;
  difficulty: number;
  tags: string[];
  visibility: ScoreVisibility;
  rejectionReason?: string;
  measures: number;
  updatedAt: string;
}

interface ScoreRow {
  id: string;
  owner_id: string;
  owner_username: string | null;
  title: string;
  composer: string | null;
  difficulty: number;
  tags: string[] | null;
  visibility: ScoreVisibility;
  rejection_reason: string | null;
  score_json: Score;
  updated_at: string;
}

function toEntry(r: ScoreRow): CloudScoreEntry {
  return {
    id: r.id,
    ownerId: r.owner_id,
    ownerUsername: r.owner_username ?? 'user',
    title: r.title,
    composer: r.composer ?? undefined,
    difficulty: r.difficulty,
    tags: r.tags ?? [],
    visibility: r.visibility,
    rejectionReason: r.rejection_reason ?? undefined,
    measures: r.score_json?.measures?.length ?? 0,
    updatedAt: r.updated_at,
  };
}

export async function getRequireScoreApproval(): Promise<boolean> {
  const sb = getSupabase();
  if (!sb) return true;
  const { data } = await sb.from('app_config').select('value').eq('key', 'require_score_approval').maybeSingle();
  return typeof data?.value === 'boolean' ? data.value : true;
}

export async function setRequireScoreApproval(requireApproval: boolean): Promise<void> {
  const sb = getSupabase();
  if (!sb) throw new Error('Cloud sync is not configured.');
  const { error } = await sb.from('app_config').upsert({
    key: 'require_score_approval',
    value: requireApproval,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function listCommunityScores(): Promise<CloudScoreEntry[]> {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('scores')
    .select('id, owner_id, owner_username, title, composer, difficulty, tags, visibility, rejection_reason, score_json, updated_at')
    .in('visibility', ['public', 'curated'])
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error || !data) return [];
  return (data as ScoreRow[]).map(toEntry);
}

export async function listPendingScores(): Promise<CloudScoreEntry[]> {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('scores')
    .select('id, owner_id, owner_username, title, composer, difficulty, tags, visibility, rejection_reason, score_json, updated_at')
    .eq('visibility', 'pending')
    .is('deleted_at', null)
    .order('updated_at', { ascending: true });
  if (error || !data) return [];
  return (data as ScoreRow[]).map(toEntry);
}

export async function listMyCloudScores(ownerId: string): Promise<CloudScoreEntry[]> {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('scores')
    .select('id, owner_id, owner_username, title, composer, difficulty, tags, visibility, rejection_reason, score_json, updated_at')
    .eq('owner_id', ownerId)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false });
  if (error || !data) return [];
  return (data as ScoreRow[]).map(toEntry);
}

export async function loadCloudScore(id: string): Promise<Score | null> {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from('scores')
    .select('score_json')
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error || !data?.score_json) return null;
  return data.score_json as Score;
}

export async function publishScoreToCloud(
  score: Score,
  opts: {
    ownerId: string;
    ownerUsername: string;
    visibility: 'private' | 'public' | 'curated';
    tags?: string[];
  },
): Promise<CloudScoreEntry> {
  const sb = getSupabase();
  if (!sb) throw new Error('Cloud sync is not configured.');
  const payload = {
    id: score.id,
    owner_id: opts.ownerId,
    owner_username: opts.ownerUsername,
    title: score.title,
    composer: score.composer ?? null,
    difficulty: estimateDifficulty(score).level,
    tags: opts.tags ?? [],
    visibility: opts.visibility,
    rejection_reason: null,
    source_format: score.source ?? 'json',
    score_json: score,
    deleted_at: null,
  };
  const { data, error } = await sb
    .from('scores')
    .upsert(payload, { onConflict: 'id' })
    .select('id, owner_id, owner_username, title, composer, difficulty, tags, visibility, rejection_reason, score_json, updated_at')
    .single();
  if (error || !data) throw new Error(error?.message ?? 'Failed to save score to cloud.');
  return toEntry(data as ScoreRow);
}

export async function moderateCloudScore(
  id: string,
  decision: 'public' | 'curated' | 'rejected',
  rejectionReason?: string,
): Promise<void> {
  const sb = getSupabase();
  if (!sb) throw new Error('Cloud sync is not configured.');
  const { error } = await sb
    .from('scores')
    .update({
      visibility: decision,
      rejection_reason: decision === 'rejected' ? (rejectionReason?.trim() || 'Does not meet guidelines') : null,
    })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

export async function softDeleteCloudScore(id: string): Promise<void> {
  const sb = getSupabase();
  if (!sb) return;
  const { error } = await sb
    .from('scores')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

export interface AdminUserEntry {
  id: string;
  username: string;
  email: string;
  role: 'user' | 'admin';
  createdAt: string;
}

export async function listAllCloudScores(): Promise<CloudScoreEntry[]> {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('scores')
    .select('id, owner_id, owner_username, title, composer, difficulty, tags, visibility, rejection_reason, score_json, updated_at')
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return (data as ScoreRow[]).map(toEntry);
}

export async function listAllProfiles(): Promise<AdminUserEntry[]> {
  const sb = getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from('profiles')
    .select('id, username, email, role, created_at')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error || !data) return [];
  return data.map((u) => ({
    id: u.id as string,
    username: u.username as string,
    email: u.email as string,
    role: u.role === 'admin' ? 'admin' : 'user',
    createdAt: u.created_at as string,
  }));
}

import { useEffect, useMemo, useState } from 'react';
import { builtInEntries, importedEntries, loadScore, deleteImportedScore, saveImportedScore, VARIANT_LABEL, type LibraryEntry } from '../../core/progress/library';
import { measureMastery } from '../../core/progress/progress';
import { serializeScore } from '../../core/score/json';
import { isCloudEnabled } from '../../core/cloud/client';
import {
  getRequireScoreApproval,
  listCommunityScores,
  listPendingScores,
  loadCloudScore,
  moderateCloudScore,
  publishScoreToCloud,
  setRequireScoreApproval,
  softDeleteCloudScore,
  type CloudScoreEntry,
} from '../../core/cloud/cloudLibrary';
import { useApp } from '../store';
import { pickFiles, downloadText } from '../importer';
import { heatColor } from '../practice/ResultsPanel';

type Filter = 'all' | 'built-in' | 'imported' | 'community' | 'admin';
type Sort = 'difficulty' | 'title' | 'recent';

export function Library() {
  const setScore = useApp((s) => s.setScore);
  const go = useApp((s) => s.go);
  const toast = useApp((s) => s.toast);
  const set = useApp((s) => s.set);
  const pendingImport = useApp((s) => s.pendingImport);
  const cloudProfile = useApp((s) => s.cloudProfile);
  const cloudEnabled = isCloudEnabled();
  const isAdmin = cloudProfile?.role === 'admin';
  const [imported, setImported] = useState<LibraryEntry[]>([]);
  const [community, setCommunity] = useState<CloudScoreEntry[]>([]);
  const [pendingScores, setPendingScores] = useState<CloudScoreEntry[]>([]);
  const [requireApproval, setRequireApprovalState] = useState(true);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('difficulty');
  const [maxDiff, setMaxDiff] = useState(10);
  const [mastery, setMastery] = useState<Map<string, Map<number, number>>>(new Map());
  const builtIns = useMemo(() => builtInEntries(), []);

  const refresh = () => void importedEntries().then(setImported).catch(() => setImported([]));
  useEffect(refresh, [pendingImport, cloudProfile]);

  const refreshCloud = async () => {
    if (!cloudEnabled) return;
    setCloudLoading(true);
    try {
      const [comm, req] = await Promise.all([listCommunityScores(), getRequireScoreApproval()]);
      setCommunity(comm);
      setRequireApprovalState(req);
      if (isAdmin) {
        setPendingScores(await listPendingScores());
      }
    } finally {
      setCloudLoading(false);
    }
  };
  useEffect(() => {
    if (filter === 'community' || filter === 'admin') void refreshCloud();
  }, [filter, isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => [...imported, ...builtIns], [imported, builtIns]);
  useEffect(() => {
    void (async () => {
      const m = new Map<string, Map<number, number>>();
      for (const e of all) {
        const ids = e.variants ? e.variants.map((v) => v.id) : [e.id];
        const merged = new Map<number, number>();
        for (const id of ids) for (const [k, v] of await measureMastery(id)) merged.set(k, Math.max(merged.get(k) ?? 0, v));
        if (merged.size) m.set(e.id, merged);
      }
      setMastery(m);
    })();
  }, [all]);

  const list = all
    .filter((e) => filter === 'all' || (filter === 'built-in') === e.builtIn)
    .filter((e) => e.difficulty <= maxDiff)
    .filter((e) => !query || `${e.title} ${e.composer ?? ''}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => (sort === 'difficulty' ? a.difficulty - b.difficulty : sort === 'title' ? a.title.localeCompare(b.title) : (b.lastPlayedAt ?? b.addedAt ?? 0) - (a.lastPlayedAt ?? a.addedAt ?? 0)));

  const open = async (id: string) => {
    const s = await loadScore(id);
    if (!s) return toast('Could not open that piece.', 'bad');
    setScore(s);
    go('practice');
  };

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Library</h1>
        <div className="row">
          <button className="btn primary" onClick={pickFiles}>
            Import a file…
          </button>
          <button className="btn" onClick={() => go('editor')}>
            Paste or write ABC
          </button>
        </div>
      </div>
      <div className="dropzone" style={{ marginBottom: 16 }}>
        Drop MusicXML (.musicxml, .xml, .mxl), MIDI (.mid), ABC (.abc) or .openkeys.json files anywhere on this page. Export from MuseScore with <i>File → Export → MusicXML</i>.
      </div>
      <div className="row" style={{ marginBottom: 16 }}>
        <input type="search" placeholder="Search title or composer" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search" style={{ minWidth: 240 }} />
        <div className="seg" aria-label="Filter">
          {(['all', 'built-in', 'imported'] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'built-in' ? 'Built-in' : 'My imports'}
            </button>
          ))}
          {cloudEnabled && (
            <button aria-pressed={filter === 'community'} onClick={() => setFilter('community')}>
              Community
            </button>
          )}
          {cloudEnabled && isAdmin && (
            <button aria-pressed={filter === 'admin'} onClick={() => setFilter('admin')}>
              Admin
            </button>
          )}
        </div>
        <label className="row small">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
            <option value="difficulty">Easiest first</option>
            <option value="title">Title</option>
            <option value="recent">Recently played</option>
          </select>
        </label>
        <label className="row small">
          Max difficulty {maxDiff}
          <input type="range" min={1} max={10} value={maxDiff} onChange={(e) => setMaxDiff(Number(e.target.value))} />
        </label>
      </div>
      {filter === 'community' ? (
        <div>
          {cloudLoading && <p className="muted">Loading community library…</p>}
          <div className="grid">
            {community
              .filter((c) => c.difficulty <= maxDiff)
              .filter((c) => !query || `${c.title} ${c.composer ?? ''} ${c.ownerUsername}`.toLowerCase().includes(query.toLowerCase()))
              .map((c) => (
                <div className="card" key={c.id}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <h3 style={{ marginBottom: 2 }}>{c.title}</h3>
                      <div className="muted small">
                        {c.composer ? `${c.composer} · ` : ''}by @{c.ownerUsername}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {c.visibility === 'curated' && <span className="pill good">Curated</span>}
                      <span className={`pill ${c.difficulty <= 3 ? 'good' : c.difficulty <= 6 ? 'warn' : 'bad'}`}>{c.difficulty}/10</span>
                    </div>
                  </div>
                  <div className="small muted" style={{ marginTop: 8 }}>{c.measures} measures</div>
                  <div className="row" style={{ marginTop: 10 }}>
                    <button
                      className="btn small primary"
                      onClick={async () => {
                        const s = await loadCloudScore(c.id);
                        if (!s) return toast('Could not load cloud score.', 'bad');
                        setScore(s);
                        go('practice');
                      }}
                    >
                      Practise
                    </button>
                    <button
                      className="btn small"
                      onClick={async () => {
                        const s = await loadCloudScore(c.id);
                        if (!s) return toast('Could not load cloud score.', 'bad');
                        await saveImportedScore(s);
                        refresh();
                        toast(`Saved “${c.title}” to My imports.`, 'good');
                      }}
                    >
                      Save to Library
                    </button>
                  </div>
                </div>
              ))}
          </div>
          {!cloudLoading && community.length === 0 && <p className="muted">No community scores yet.</p>}
        </div>
      ) : filter === 'admin' && isAdmin ? (
        <div className="col" style={{ gap: 16 }}>
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <strong>Require Admin Approval for Public Scores</strong>
                <div className="small muted">
                  When enabled, user-published scores wait in the queue below before appearing in Community.
                </div>
              </div>
              <button
                className={`btn small ${requireApproval ? 'primary' : ''}`}
                onClick={async () => {
                  const next = !requireApproval;
                  await setRequireScoreApproval(next);
                  setRequireApprovalState(next);
                  toast(next ? 'Approval required is now ON.' : 'Auto-publish is now ON (no approval needed).', 'info');
                }}
              >
                {requireApproval ? 'Approval: ON' : 'Approval: OFF'}
              </button>
            </div>
          </div>
          <h3>Pending Approval ({pendingScores.length})</h3>
          <div className="grid">
            {pendingScores.map((p) => (
              <div className="card" key={p.id}>
                <h3 style={{ marginBottom: 2 }}>{p.title}</h3>
                <div className="muted small">
                  {p.composer ? `${p.composer} · ` : ''}submitted by @{p.ownerUsername} · {p.measures} measures
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <button
                    className="btn small"
                    onClick={async () => {
                      const s = await loadCloudScore(p.id);
                      if (s) { setScore(s); go('practice'); }
                    }}
                  >
                    Preview
                  </button>
                  <button
                    className="btn small primary"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'public');
                      toast(`Approved “${p.title}” as Public.`, 'good');
                      void refreshCloud();
                    }}
                  >
                    Approve Public
                  </button>
                  <button
                    className="btn small"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'curated');
                      toast(`Approved “${p.title}” as Curated.`, 'good');
                      void refreshCloud();
                    }}
                  >
                    Curate
                  </button>
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'rejected', 'Rejected by admin');
                      toast(`Rejected “${p.title}”.`, 'info');
                      void refreshCloud();
                    }}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
          {pendingScores.length === 0 && <p className="muted">No scores waiting for review.</p>}
        </div>
      ) : (
      <>
      <div className="grid">
        {list.map((e) => (
          <div className="card" key={e.id}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <h3 style={{ marginBottom: 2 }}>{e.title}</h3>
                <div className="muted small">{e.composer}</div>
              </div>
              <span className={`pill ${e.difficulty <= 3 ? 'good' : e.difficulty <= 6 ? 'warn' : 'bad'}`} title="Difficulty (1–10)">
                {e.difficulty}/10
              </span>
            </div>
            {e.blurb && <p className="small muted" style={{ margin: '8px 0' }}>{e.blurb}</p>}
            <MasteryStrip measures={e.measures} mastery={mastery.get(e.id)} />
            <div className="row" style={{ marginTop: 10 }}>
              {e.variants ? (
                e.variants.map((v) => (
                  <button key={v.id} className="btn small" onClick={() => void open(v.id)} title={`Difficulty ${v.difficulty}/10`}>
                    {VARIANT_LABEL[v.variant]}
                  </button>
                ))
              ) : (
                <>
                  <button className="btn small primary" onClick={() => void open(e.id)}>
                    Practise
                  </button>
                  <button
                    className="btn small"
                    onClick={async () => {
                      const s = await loadScore(e.id);
                      if (s) set({ pendingImport: s });
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="btn small"
                    onClick={async () => {
                      const s = await loadScore(e.id);
                      if (s) downloadText(`${s.title.replace(/[^\w\- ]+/g, '')}.openkeys.json`, serializeScore(s));
                    }}
                  >
                    Export
                  </button>
                  {cloudProfile && (
                    <button
                      className="btn small"
                      onClick={async () => {
                        const s = await loadScore(e.id);
                        if (!s) return;
                        try {
                          const saved = await publishScoreToCloud(s, {
                            ownerId: cloudProfile.id,
                            ownerUsername: cloudProfile.username,
                            visibility: isAdmin ? 'curated' : 'public',
                          });
                          toast(
                            saved.visibility === 'pending'
                              ? `Submitted “${e.title}” for Admin approval.`
                              : `Published “${e.title}” to Community!`,
                            'good',
                          );
                        } catch (err) {
                          toast(err instanceof Error ? err.message : 'Failed to publish.', 'bad');
                        }
                      }}
                    >
                      {isAdmin ? 'Publish Curated' : 'Share Public'}
                    </button>
                  )}
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      if (!confirm(`Remove “${e.title}” and its progress from your library?`)) return;
                      await deleteImportedScore(e.id);
                      if (cloudProfile) void softDeleteCloudScore(e.id);
                      refresh();
                    }}
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      {list.length === 0 && <p className="muted">Nothing matches. Try clearing the search.</p>}
      </>
      )}
    </div>
  );
}

export function MasteryStrip({ measures, mastery }: { measures: number; mastery?: Map<number, number> }) {
  if (!mastery || mastery.size === 0) return <div className="small muted">Not practised yet</div>;
  const n = Math.min(measures, 64);
  return (
    <div style={{ display: 'flex', gap: 1, height: 10 }} aria-label="Mastery by bar" title="Mastery by bar">
      {Array.from({ length: n }, (_, i) => {
        const v = mastery.get(i);
        return <div key={i} style={{ flex: 1, background: v === undefined ? 'var(--bg-3)' : heatColor(v).background }} />;
      })}
    </div>
  );
}

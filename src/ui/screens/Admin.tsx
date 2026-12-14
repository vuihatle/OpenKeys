import { useEffect, useState } from 'react';
import {
  getRequireScoreApproval,
  listAllCloudScores,
  listAllProfiles,
  loadCloudScore,
  moderateCloudScore,
  setRequireScoreApproval,
  softDeleteCloudScore,
  type AdminUserEntry,
  type CloudScoreEntry,
  type ScoreVisibility,
} from '../../core/cloud/cloudLibrary';
import { useApp } from '../store';

type AdminTab = 'pending' | 'scores' | 'users' | 'config';

export function AdminScreen() {
  const cloudProfile = useApp((s) => s.cloudProfile);
  const setScore = useApp((s) => s.setScore);
  const go = useApp((s) => s.go);
  const toast = useApp((s) => s.toast);

  const [tab, setTab] = useState<AdminTab>('pending');
  const [loading, setLoading] = useState(false);
  const [scores, setScores] = useState<CloudScoreEntry[]>([]);
  const [users, setUsers] = useState<AdminUserEntry[]>([]);
  const [requireApproval, setRequireApproval] = useState(true);
  const [query, setQuery] = useState('');
  const [visFilter, setVisFilter] = useState<'all' | ScoreVisibility>('all');

  const isAdmin = cloudProfile?.role === 'admin';

  const loadAll = async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [allScores, allUsers, req] = await Promise.all([
        listAllCloudScores(),
        listAllProfiles(),
        getRequireScoreApproval(),
      ]);
      setScores(allScores);
      setUsers(allUsers);
      setRequireApproval(req);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!isAdmin) {
    return (
      <div className="page">
        <div className="card">
          <h2>Admin Access Required</h2>
          <p className="muted">Sign in with an Admin account to access server library moderation and user management.</p>
        </div>
      </div>
    );
  }

  const pending = scores.filter((s) => s.visibility === 'pending');
  const filteredScores = scores
    .filter((s) => visFilter === 'all' || s.visibility === visFilter)
    .filter((s) => !query || `${s.title} ${s.composer ?? ''} ${s.ownerUsername}`.toLowerCase().includes(query.toLowerCase()));
  const filteredUsers = users.filter(
    (u) => !query || `${u.username} ${u.email} ${u.role}`.toLowerCase().includes(query.toLowerCase()),
  );

  const preview = async (id: string) => {
    const s = await loadCloudScore(id);
    if (!s) return toast('Could not load score.', 'bad');
    setScore(s);
    go('practice');
  };

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0 }}>Admin Dashboard</h1>
          <div className="small muted">Manage community scores, approval workflow, and registered users.</div>
        </div>
        <div className="row">
          <button className="btn small" onClick={() => go('editor')}>
            + New ABC Score
          </button>
          <button className="btn small primary" onClick={() => void loadAll()} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      <div className="grid" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="small muted">Pending Approval</div>
          <div style={{ fontSize: 28, fontWeight: 500 }}>{pending.length}</div>
        </div>
        <div className="card">
          <div className="small muted">Total Cloud Scores</div>
          <div style={{ fontSize: 28, fontWeight: 500 }}>{scores.length}</div>
        </div>
        <div className="card">
          <div className="small muted">Registered Users</div>
          <div style={{ fontSize: 28, fontWeight: 500 }}>{users.length}</div>
        </div>
        <div className="card">
          <div className="small muted">Public Approval Mode</div>
          <div style={{ fontSize: 20, fontWeight: 500, marginTop: 4 }}>
            <span className={`pill ${requireApproval ? 'warn' : 'good'}`}>
              {requireApproval ? 'Approval Required' : 'Auto-Publish'}
            </span>
          </div>
        </div>
      </div>

      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
        <div className="seg" aria-label="Admin sections">
          <button aria-pressed={tab === 'pending'} onClick={() => setTab('pending')}>
            Pending ({pending.length})
          </button>
          <button aria-pressed={tab === 'scores'} onClick={() => setTab('scores')}>
            All Scores ({scores.length})
          </button>
          <button aria-pressed={tab === 'users'} onClick={() => setTab('users')}>
            Users ({users.length})
          </button>
          <button aria-pressed={tab === 'config'} onClick={() => setTab('config')}>
            Moderation Settings
          </button>
        </div>

        {(tab === 'scores' || tab === 'users') && (
          <div className="row">
            {tab === 'scores' && (
              <select value={visFilter} onChange={(e) => setVisFilter(e.target.value as 'all' | ScoreVisibility)} aria-label="Visibility filter">
                <option value="all">All statuses</option>
                <option value="curated">Curated</option>
                <option value="public">Public</option>
                <option value="pending">Pending</option>
                <option value="private">Private</option>
                <option value="rejected">Rejected</option>
              </select>
            )}
            <input
              type="search"
              placeholder={tab === 'users' ? 'Search username or email…' : 'Search score or author…'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
      </div>

      {tab === 'pending' && (
        <div>
          <div className="grid">
            {pending.map((p) => (
              <div className="card" key={p.id}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <h3 style={{ marginBottom: 2 }}>{p.title}</h3>
                    <div className="small muted">
                      {p.composer ? `${p.composer} · ` : ''}by @{p.ownerUsername} · {p.measures} measures
                    </div>
                  </div>
                  <span className="pill warn">Pending</span>
                </div>
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn small" onClick={() => void preview(p.id)}>
                    Preview
                  </button>
                  <button
                    className="btn small primary"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'public');
                      toast(`Approved “${p.title}” as Public.`, 'good');
                      void loadAll();
                    }}
                  >
                    Approve Public
                  </button>
                  <button
                    className="btn small"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'curated');
                      toast(`Approved “${p.title}” as Curated.`, 'good');
                      void loadAll();
                    }}
                  >
                    Curate
                  </button>
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      await moderateCloudScore(p.id, 'rejected', 'Rejected by admin');
                      toast(`Rejected “${p.title}”.`, 'info');
                      void loadAll();
                    }}
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
          {pending.length === 0 && <p className="muted">No scores waiting for approval.</p>}
        </div>
      )}

      {tab === 'scores' && (
        <div>
          <div className="grid">
            {filteredScores.map((s) => (
              <div className="card" key={s.id}>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <h3 style={{ marginBottom: 2 }}>{s.title}</h3>
                    <div className="small muted">
                      {s.composer ? `${s.composer} · ` : ''}by @{s.ownerUsername} · {s.measures}m
                    </div>
                  </div>
                  <span className={`pill ${s.visibility === 'curated' || s.visibility === 'public' ? 'good' : s.visibility === 'pending' ? 'warn' : 'bad'}`}>
                    {s.visibility}
                  </span>
                </div>
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="btn small" onClick={() => void preview(s.id)}>
                    Preview
                  </button>
                  {s.visibility !== 'curated' && (
                    <button
                      className="btn small primary"
                      onClick={async () => {
                        await moderateCloudScore(s.id, 'curated');
                        toast(`Marked “${s.title}” as Curated.`, 'good');
                        void loadAll();
                      }}
                    >
                      Curate
                    </button>
                  )}
                  {s.visibility !== 'public' && (
                    <button
                      className="btn small"
                      onClick={async () => {
                        await moderateCloudScore(s.id, 'public');
                        toast(`Set “${s.title}” to Public.`, 'good');
                        void loadAll();
                      }}
                    >
                      Make Public
                    </button>
                  )}
                  <button
                    className="btn small ghost"
                    onClick={async () => {
                      if (!confirm(`Delete “${s.title}” from server?`)) return;
                      await softDeleteCloudScore(s.id);
                      toast(`Deleted “${s.title}”.`, 'info');
                      void loadAll();
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
          {filteredScores.length === 0 && <p className="muted">No matching cloud scores.</p>}
        </div>
      )}

      {tab === 'users' && (
        <div className="card" style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--line)' }}>
                <th style={{ padding: '8px 12px' }}>Username</th>
                <th style={{ padding: '8px 12px' }}>Email</th>
                <th style={{ padding: '8px 12px' }}>Role</th>
                <th style={{ padding: '8px 12px' }}>Joined</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => (
                <tr key={u.id} style={{ borderBottom: '1px solid var(--line-soft)' }}>
                  <td style={{ padding: '8px 12px' }}><strong>@{u.username}</strong></td>
                  <td style={{ padding: '8px 12px' }} className="muted">{u.email}</td>
                  <td style={{ padding: '8px 12px' }}>
                    <span className={`pill ${u.role === 'admin' ? 'good' : ''}`}>{u.role}</span>
                  </td>
                  <td style={{ padding: '8px 12px' }} className="muted small">
                    {new Date(u.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filteredUsers.length === 0 && <p className="muted" style={{ padding: 12 }}>No users found.</p>}
        </div>
      )}

      {tab === 'config' && (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <strong>Require Admin Approval for User Public Scores</strong>
              <div className="small muted">
                When ON, scores shared as public by regular users stay in Pending until an Admin approves them. When OFF, they publish to Community immediately.
              </div>
            </div>
            <button
              className={`btn ${requireApproval ? 'primary' : ''}`}
              onClick={async () => {
                const next = !requireApproval;
                await setRequireScoreApproval(next);
                setRequireApproval(next);
                toast(next ? 'Approval requirement enabled.' : 'Auto-publish enabled (no approval needed).', 'info');
              }}
            >
              {requireApproval ? 'Approval: ON' : 'Approval: OFF'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

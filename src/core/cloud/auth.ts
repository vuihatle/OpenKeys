import { getSupabase } from './client';

export interface CloudProfile {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
}

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,24}$/;

export function validateUsername(username: string): string | null {
  const u = username.trim();
  if (!USERNAME_RE.test(u)) {
    return 'Username must be 3-24 characters (letters, numbers, _, ., -).';
  }
  return null;
}

/** Resolves username -> email via RPC and signs in with password. */
export async function signInWithUsername(username: string, password: string): Promise<CloudProfile> {
  const sb = getSupabase();
  if (!sb) throw new Error('Cloud sync is not configured.');
  const cleanUser = username.trim();
  if (!cleanUser || !password) throw new Error('Please enter username and password.');

  const { data: email, error: rpcErr } = await sb.rpc('get_email_by_username', { p_username: cleanUser });
  if (rpcErr) throw new Error(rpcErr.message);
  if (!email || typeof email !== 'string') {
    throw new Error('Invalid username or password.');
  }

  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    throw new Error('Invalid username or password.');
  }
  const profile = await fetchProfile(data.user.id);
  if (!profile) throw new Error('Profile not found.');
  return profile;
}

/** Registers a new account with username, email and password. */
export async function signUpWithUsername(
  username: string,
  email: string,
  password: string,
): Promise<{ profile: CloudProfile | null; needsEmailConfirm: boolean }> {
  const sb = getSupabase();
  if (!sb) throw new Error('Cloud sync is not configured.');
  const cleanUser = username.trim();
  const cleanEmail = email.trim();
  const uErr = validateUsername(cleanUser);
  if (uErr) throw new Error(uErr);
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('Please enter a valid email.');
  if (password.length < 6) throw new Error('Password must be at least 6 characters.');

  const { data: available, error: availErr } = await sb.rpc('is_username_available', { p_username: cleanUser });
  if (availErr) throw new Error(availErr.message);
  if (!available) throw new Error('This username is already taken.');

  const { data, error } = await sb.auth.signUp({
    email: cleanEmail,
    password,
    options: {
      data: { username: cleanUser, display_name: cleanUser },
    },
  });
  if (error) throw new Error(error.message);

  // If email confirmation is enabled in Supabase, session may be null until verified.
  if (!data.session || !data.user) {
    return { profile: null, needsEmailConfirm: true };
  }
  const profile = await fetchProfile(data.user.id);
  if (!profile) {
    throw new Error('Account created, but failed to load profile (check Supabase table permissions).');
  }
  return { profile, needsEmailConfirm: false };
}

export async function signOutCloud(): Promise<void> {
  const sb = getSupabase();
  if (!sb) return;
  await sb.auth.signOut();
}

export async function fetchProfile(userId: string): Promise<CloudProfile | null> {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from('profiles')
    .select('id, username, email, display_name, role')
    .eq('id', userId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: data.id as string,
    username: data.username as string,
    email: data.email as string,
    displayName: (data.display_name as string | null) ?? (data.username as string),
    role: data.role === 'admin' ? 'admin' : 'user',
  };
}

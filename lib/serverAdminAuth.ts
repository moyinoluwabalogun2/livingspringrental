
import { NextRequest, NextResponse } from 'next/server';

export type VerifiedAdmin = {
  uid: string;
  email: string;
  role: 'owner' | 'admin';
};

export class AdminAuthError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'AdminAuthError';
  }
}

type AccountLookup = {
  users?: Array<{ localId?: string; email?: string }>;
};

type AdminFirestoreDocument = {
  fields?: {
    active?: { booleanValue?: boolean };
    role?: { stringValue?: string };
  };
};

/**
 * Verifies a Firebase ID token, checks ADMIN_EMAILS, and checks the
 * same /admins/{uid} role document used by firestore.rules.
 * A valid sign-in token alone does NOT grant admin access.
 */
export async function requireServerAdmin(
  request: NextRequest
): Promise<VerifiedAdmin> {
  const authorization = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);

  if (!match) {
    throw new AdminAuthError('Admin sign-in required.', 401);
  }

  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim();
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim();

  const allowedEmails = new Set(
    (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
  );

  if (!apiKey || !projectId || allowedEmails.size === 0) {
    console.error('Server admin authorization is not configured.');
    throw new AdminAuthError('Admin authorization is unavailable.', 503);
  }

  const idToken = match[1];

  let lookupResponse: Response;

  try {
    lookupResponse = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        cache: 'no-store',
      }
    );
  } catch {
    throw new AdminAuthError('Admin verification service unavailable.', 503);
  }

  if (!lookupResponse.ok) {
    if (lookupResponse.status >= 500 || lookupResponse.status === 429) {
      throw new AdminAuthError('Admin verification service unavailable.', 503);
    }

    throw new AdminAuthError('Invalid or expired admin session.', 401);
  }

  let lookup: AccountLookup;

  try {
    lookup = (await lookupResponse.json()) as AccountLookup;
  } catch {
    throw new AdminAuthError('Admin verification service unavailable.', 503);
  }

  const account = lookup.users?.[0];
  const uid = account?.localId?.trim();
  const email = account?.email?.trim().toLowerCase();

  if (!uid || !email) {
    throw new AdminAuthError('Invalid or expired admin session.', 401);
  }

  if (!allowedEmails.has(email)) {
    throw new AdminAuthError(
      'This account is not authorized for administration.',
      403
    );
  }

  const documentUrl =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/admins/${encodeURIComponent(uid)}`;

  let profileResponse: Response;

  try {
    profileResponse = await fetch(documentUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      cache: 'no-store',
    });
  } catch {
    throw new AdminAuthError('Admin profile service unavailable.', 503);
  }

  if (profileResponse.status === 403 || profileResponse.status === 404) {
    throw new AdminAuthError(
      'Your account does not have an active admin role.',
      403
    );
  }

  if (profileResponse.status === 401) {
    throw new AdminAuthError('Invalid or expired admin session.', 401);
  }

  if (!profileResponse.ok) {
    throw new AdminAuthError('Admin profile service unavailable.', 503);
  }

  let profile: AdminFirestoreDocument;

  try {
    profile = (await profileResponse.json()) as AdminFirestoreDocument;
  } catch {
    throw new AdminAuthError('Admin profile service unavailable.', 503);
  }

  const role = profile.fields?.role?.stringValue;

  if (
    profile.fields?.active?.booleanValue !== true ||
    (role !== 'owner' && role !== 'admin')
  ) {
    throw new AdminAuthError(
      'Your account does not have an active admin role.',
      403
    );
  }

  return { uid, email, role };
}

export function adminApiErrorResponse(
  error: unknown,
  fallback = 'Unable to process the admin request.'
) {
  if (error instanceof AdminAuthError) {
    return NextResponse.json(
      { ok: false, error: error.message },
      {
        status: error.status,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }

  return NextResponse.json(
    { ok: false, error: fallback },
    {
      status: 500,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

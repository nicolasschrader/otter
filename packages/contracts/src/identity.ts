import type { SignInMethod } from "./relay.ts";

/** A signed-in session, as Otter Accounts gives it to the Mail relay. */
export interface IdentitySession {
  session: { id: string; token: string; userId: string; expiresAt: Date; createdAt: Date };
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
    name: string;
    image?: string | null;
    /** How the account can sign in, in the order the methods were added. */
    signInMethods: SignInMethod[];
  };
}

/** Otter Accounts' private entrypoint for the Mail relay (the relay's `ACCOUNTS` binding). */
export interface MailIdentity {
  /** Accounts' routes on the relay's own hosts, keeping Mail's cookies. */
  fetch(request: Request): Promise<Response>;
  getSession(headers: Record<string, string>): Promise<IdentitySession | null>;
}

/** The Mail relay's private entrypoint for Otter Accounts (Accounts' `MAIL` binding). */
export interface IdentityLifecycle {
  /** Ends the user's push and realtime connections: one session's, or all of them. */
  disconnect(userId: string, sessionId?: string): Promise<void>;
  /** Removes Mail's data for a deleted account. */
  deleteUser(userId: string): Promise<void>;
}

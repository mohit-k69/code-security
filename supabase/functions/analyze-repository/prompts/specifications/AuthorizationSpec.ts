// ─── Authorization Security Checkpoint ───────────────────────────
// SEC-AUTHZ-001 — Authorization Review v1.0
//
// Determines whether authenticated users can only access data and
// perform actions they are explicitly authorized to access or perform.
//
// Covers resource ownership, server-side enforcement, admin access,
// privilege escalation, multi-tenant isolation, and sensitive
// operation authorization.

import type { ReviewSpecification } from "./ReviewSpecification.ts";

export const AuthorizationSpec: ReviewSpecification = {
  id: "SEC-AUTHZ-001",
  name: "Authorization Review",
  version: "1.1",
  category: "authorization",

  description:
    "Determines whether authenticated users can only access data and perform " +
    "actions they are explicitly authorized to access or perform. Evaluates " +
    "resource ownership verification, server-side authorization enforcement, " +
    "administrative access protection, privilege escalation prevention, " +
    "multi-tenant data isolation, and sensitive operation authorization.",

  criteria: [
    // ────────────────────────────────────────────────────────────────
    // C1 — Resource Ownership
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C1",
      name: "Resource Ownership",
      description:
        "Users must only be able to access resources they own or are explicitly " +
        "permitted to access. Every data retrieval, update, and deletion that " +
        "accepts a user-controlled resource identifier (ID, slug, UUID) must " +
        "verify that the requesting user is the owner or has an explicit grant. " +
        "Direct Object Reference (IDOR) vulnerabilities occur when resource " +
        "lookups use a client-supplied ID without filtering by the authenticated " +
        "user's identity.\n\n" +
        "PASS: All resource access paths include ownership verification " +
        "(e.g., WHERE id = ? AND user_id = ?, or an explicit permission check " +
        "before returning data). No user-controlled IDs are used for lookups " +
        "without ownership filtering.\n" +
        "FAIL: The snippet explicitly demonstrates broken access control logic or an explicit authorization bypass in the supplied code. Do NOT infer missing authorization, authentication, or middleware; instead use NOT_VERIFIED or NO FINDING.\n" +
        "STATIC ASSETS EXCEPTION: Do not flag IDOR (AUTHZ-C1) for fetching generic static files, assets, or documents from a shared directory (e.g., `/var/www/downloads`) unless the code explicitly establishes that the files are user-scoped or contain sensitive user data.\n" +
        "NOT_VERIFIED: Resource ownership logic is delegated to a data access " +
        "layer, ORM policy, or missing downstream database authorization logic not included in the provided context, or authorization is simply not visible in the snippet.",
    },

    // ────────────────────────────────────────────────────────────────
    // C2 — Server-side Authorization Enforcement
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C2",
      name: "Server-side Authorization Enforcement",
      description:
        "Authorization decisions must be enforced on the server (backend API, " +
        "edge function, or server component). Client-side checks (hiding UI " +
        "elements, disabling buttons, conditional rendering based on role) are " +
        "for UX only and must never be the sole authorization mechanism. " +
        "Every API endpoint that serves protected data or performs protected " +
        "actions must independently validate the caller's permissions.\n\n" +
        "PASS: Authorization is enforced server-side via middleware, guards, " +
        "or inline checks before data access or mutation. Client-side checks " +
        "exist only as complementary UX.\n" +
        "FAIL: Authorization is performed only on the client (e.g., checking " +
        "role in React state, hiding admin routes in the frontend router, " +
        "conditional rendering without a corresponding server check). Or the " +
        "API endpoint returns data without verifying permissions.\n" +
        "NOT_VERIFIED: The server-side handler delegates authorization to " +
        "middleware or a framework feature not visible in the provided files.",
    },

    // ────────────────────────────────────────────────────────────────
    // C3 — Administrative Access Protection
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C3",
      name: "Administrative Access Protection",
      description:
        "Administrative functionality (user management, system configuration, " +
        "audit logs, billing management, feature flags) must be accessible " +
        "only to users with an explicit administrator role or permission. " +
        "Admin routes and endpoints must be protected by role-checking " +
        "middleware or guards. Admin panels must not be accessible by " +
        "simply knowing the URL path.\n\n" +
        "PASS: All admin routes and endpoints are protected by role/permission " +
        "checks (e.g., requireRole('admin'), isAdmin middleware). Admin " +
        "functionality cannot be accessed by regular users.\n" +
        "FAIL: Admin routes lack role guards, admin endpoints are accessible " +
        "to any authenticated user, or admin checks rely on client-side " +
        "routing only. Security-through-obscurity (hiding the URL) is not " +
        "acceptable.\n" +
        "NOT_VERIFIED: Admin route protection is configured in a routing " +
        "file, gateway, or middleware layer not included in the context.",
    },

    // ────────────────────────────────────────────────────────────────
    // C4 — Privilege Escalation Prevention
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C4",
      name: "Privilege Escalation Prevention",
      description:
        "Users must not be able to gain higher privileges than those explicitly " +
        "assigned to them. Check for: users setting their own role via request " +
        "body (mass assignment), modifying role/permission fields in profile " +
        "update endpoints, parameter injection in invitation or registration " +
        "flows (e.g., role=admin in signup body), JWT claims that can be " +
        "manipulated without server validation, and inconsistent permission " +
        "checks across related endpoints.\n\n" +
        "PASS: Role and permission fields are protected from user modification. " +
        "Update endpoints explicitly whitelist allowed fields. Role assignment " +
        "is restricted to authorized administrators only.\n" +
        "FAIL: Users can set or modify their own role/permissions via API " +
        "parameters. Mass assignment allows role escalation. Registration " +
        "or invitation flows accept a role parameter without validation. " +
        "Or permission checks are inconsistent (e.g., read is checked but " +
        "write is not).\n" +
        "NOT_VERIFIED: Role management logic is handled by an IAM system, " +
        "ORM guard, or middleware not visible in the provided files.",
    },

    // ────────────────────────────────────────────────────────────────
    // C5 — Multi-tenant Isolation
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C5",
      name: "Multi-tenant Isolation",
      description:
        "In multi-tenant systems, users must not be able to access, modify, " +
        "or delete data belonging to another organization, workspace, or " +
        "tenant. Every database query in a multi-tenant context must include " +
        "a tenant filter (e.g., WHERE tenant_id = ?). Tenant identifiers " +
        "must be derived from the authenticated session, not from request " +
        "parameters that can be manipulated. Cross-tenant references via " +
        "foreign keys or shared resources must be validated.\n\n" +
        "PASS: All data queries are scoped to the authenticated user's tenant. " +
        "Tenant ID is derived from the session/token, not from user input. " +
        "Cross-tenant access is explicitly prevented.\n" +
        "FAIL: Queries lack tenant filtering, tenant ID comes from request " +
        "parameters instead of the authenticated session, or cross-tenant " +
        "data access is possible via ID manipulation.\n" +
        "NOT_VERIFIED: Multi-tenancy is not applicable (single-tenant app), " +
        "or tenant scoping is enforced at the database/ORM layer not visible " +
        "in the provided files.",
    },

    // ────────────────────────────────────────────────────────────────
    // C6 — Sensitive Operation Authorization
    // ────────────────────────────────────────────────────────────────
    {
      id: "AUTHZ-C6",
      name: "Sensitive Operation Authorization",
      description:
        "High-risk operations must perform explicit authorization checks " +
        "before execution. Sensitive operations include: resource deletion, " +
        "bulk updates, billing and payment changes, system configuration " +
        "changes, user account management (invite, suspend, delete), " +
        "API key generation or revocation, and data export. These operations " +
        "must verify the caller has the specific permission required, not " +
        "just that they are authenticated.\n\n" +
        "PASS: Sensitive operations include authorization checks that verify " +
        "the caller's specific permission (e.g., canDelete, canManageBilling). " +
        "Authorization is checked before the operation executes.\n" +
        "FAIL: Sensitive operations are accessible to any authenticated user " +
        "without permission checks. Or authorization is checked after the " +
        "operation has already executed (check-then-act race condition). " +
        "Or bulk operations bypass per-resource authorization.\n" +
        "NOT_VERIFIED: Authorization for sensitive operations is handled by " +
        "a policy engine or middleware not visible in the provided files.",
    },
  ],

  promptInstruction:
    "### Rules\n" +
    "- This check judges what a logged-in user may do (authorization), not who the user is (authentication). An endpoint with no login check at all is an authentication finding (SEC-AUTH-001). An endpoint that identifies the user but never checks whether that user may perform this action is an authorization finding here.\n" +
    "- Do not flag login, registration, password reset or token issuance endpoints (`/login`, `/register`, `/token`) for missing authorization: they are unauthenticated by design.\n" +
    "- A visible route (`/api/profile`, `app.post`, `router.put`) that uses a client-controlled identifier (`req.body.userId`) to read, update or delete records with no ownership or permission check is FAIL (AUTHZ-C1, `BUSINESS_LOGIC_FLAW`).\n" +
    "- The check must happen before the sensitive action. An action followed by a check, or a check-then-act race, is FAIL.\n" +
    "- A query that only loads a user by token or ID for authentication or session purposes is not IDOR, unless missing enforcement is evident.\n" +
    "- Do not infer missing authorization in a partial helper snippet: report only what the supplied code proves.\n" +
    "- Precedence: when an operation is reported as a specific flaw (mass assignment AUTHZ-C4, IDOR AUTHZ-C1), do not also report missing general authorization (AUTHZ-C2, AUTHZ-C3, AUTHZ-C6) for the same operation.\n" +
    "\n" +
    "### Vulnerability class\n" +
    "Only `BUSINESS_LOGIC_FLAW` and `AUTH_BYPASS` are allowed for this check; never `AUTHORIZATION_FAILURE`, `IDOR` or any other class.\n" +
    "- `BUSINESS_LOGIC_FLAW`: IDOR, missing ownership checks and client-controlled object IDs (AUTHZ-C1), even when server-side enforcement is missing; privilege escalation and mass assignment (AUTHZ-C4); authorization enforced only on the client (AUTHZ-C2).\n" +
    "- `AUTH_BYPASS`: a missing role or admin guard on an admin route (AUTHZ-C3), or bypassing an existing authentication or authorization guard. Reserve it for controls that are directly bypassed.\n" +
    "\n" +
    "### Not in scope (owned by another check)\n" +
    "- JWT creation, signing, expiry and validation: SEC-SESSION-001.\n" +
    "- An endpoint with no authentication at all: SEC-AUTH-001.\n" +
    "\n" +
    "### Severity\n" +
    "- IDOR or missing ownership checks (AUTHZ-C1), privilege escalation (AUTHZ-C4) and multi-tenant isolation failures (AUTHZ-C5): almost always critical.\n" +
    "- Missing authorization on a write, delete or other destructive operation: usually critical.\n" +
    "- Missing authorization on a read-only operation: usually warning. Do not raise it to critical only because the data is internal or admin data, unless a criterion defines that case as critical.\n" +
    "- Bypassing an existing guard (AUTH_BYPASS) or privilege escalation: critical, for reads and writes alike.",
};

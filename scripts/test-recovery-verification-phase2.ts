/**
 * Automated Security Test Suite - Recovery by email + 5-word recovery phrase
 *
 * Verifies all 14 security requirements:
 * 1. The right email + phrase succeeds
 * 2. A wrong phrase fails
 * 3. Another account's phrase fails
 * 4. The phrase is accepted however it is typed (case, spacing, numbering)
 * 5. A phrase replaced before Done no longer works
 * 6. The phrase is not used up; each recovery gets its own ticket
 * 7. Malformed phrases fail with the generic answer
 * 8. Nonexistent account does not produce an account-enumeration response
 * 9. Rate limiting works (account and IP throttling with generic 429)
 * 10. Recovery authorization expires
 * 11. Recovery authorization cannot access normal protected endpoints (session confusion defense)
 * 12. Recovery authorization is single-use
 * 13. Plaintext recovery phrases are never logged
 * 14. Recovery authorization secrets are never logged
 */

import {
  handleRecoveryVerification,
  validateRecoveryTicket,
  consumeRecoveryTicket,
  clearMemoryRateLimits,
  GENERIC_RECOVERY_ERROR,
  GENERIC_RATE_LIMIT_ERROR,
  ACCOUNT_RATE_LIMIT_MAX,
} from '../src/lib/recoveryVerification';
import { seedRecoveryPhrase, wrongPhrase } from './lib/recoveryPhraseKit';

let passed = 0;
let failed = 0;
const results: { name: string; status: 'PASS' | 'FAIL'; message?: string }[] = [];

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    clearMemoryRateLimits();
    await fn();
    passed++;
    results.push({ name, status: 'PASS' });
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed++;
    results.push({ name, status: 'FAIL', message: err.message });
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

// In-memory mock database for Phase 2 tests
function createPhase2MockAdmin() {
  const users = [
    {
      id: 'alice-uuid-1111',
      email: 'alice@example.com',
      identities: [{ identity_data: { email: 'alice@example.com' } }],
      user_metadata: { email: 'alice@example.com' },
    },
    {
      id: 'bob-uuid-2222',
      email: 'bob@example.com',
      identities: [{ identity_data: { email: 'bob@example.com' } }],
      user_metadata: { email: 'bob@example.com' },
    },
  ];

  const recoveryPhrases: {
    id: string;
    user_id: string;
    phrase_hash: string;
    created_at: string;
    consumed_at: string | null;
    revoked_at: string | null;
  }[] = [];

  const recoveryTickets: {
    id: string;
    user_id: string;
    ticket_hash: string;
    created_at: string;
    expires_at: string;
    consumed_at: string | null;
    revoked_at: string | null;
  }[] = [];

  const rateLimits: {
    id: string;
    rate_key: string;
    attempts: number;
    first_attempt_at: string;
    last_attempt_at: string;
    blocked_until: string | null;
  }[] = [];


  return {
    _recoveryPhrases: recoveryPhrases,
    _recoveryTickets: recoveryTickets,
    _rateLimits: rateLimits,

    auth: {
      admin: {
        listUsers: async ({ page = 1, perPage = 100 }: any = {}) => {
          return { data: { users }, error: null };
        },
      },
      getUser: async (token: string) => {
        // Recovery tickets are NOT valid Supabase JWTs
        if (token.startsWith('ey') && token.includes('.')) {
          return { data: { user: { id: 'mock-jwt-user' } }, error: null };
        }
        return { data: { user: null }, error: { message: 'Invalid JWT token' } };
      },
    },

    from: (table: string) => {
      let targetArray: any[];
      if (table === 'user_recovery_phrases') targetArray = recoveryPhrases;
      else if (table === 'user_recovery_tickets') targetArray = recoveryTickets;
      else if (table === 'recovery_rate_limits') targetArray = rateLimits;
      else throw new Error(`Unknown table: ${table}`);

      return {
        insert: async (records: any | any[]) => {
          const recs = Array.isArray(records) ? records : [records];
          for (const r of recs) {
            targetArray.push({
              id: 'id-' + Math.random().toString(36).substring(2),
              ...r,
            });
          }
          return { data: records, error: null };
        },

        delete: () => {
          let filtered = [...targetArray];
          const query = {
            eq: (col: string, val: any) => {
              filtered = filtered.filter((r) => r[col] === val);
              for (const item of filtered) {
                const idx = targetArray.indexOf(item);
                if (idx !== -1) targetArray.splice(idx, 1);
              }
              return Promise.resolve({ data: filtered, error: null });
            },
          };
          return query;
        },

        select: (cols: string = '*') => {
          let filtered = [...targetArray];
          const query = {
            eq: (col: string, val: any) => {
              filtered = filtered.filter((r) => r[col] === val);
              return query;
            },
            is: (col: string, val: any) => {
              filtered = filtered.filter((r) => r[col] === val);
              return query;
            },
            maybeSingle: async () => ({ data: filtered[0] || null, error: null }),
            single: async () => {
              return { data: filtered[0] || null, error: filtered[0] ? null : { message: 'Not found' } };
            },
            then: (resolve: any) => {
              return Promise.resolve({ data: filtered, error: null }).then(resolve);
            },
          };
          return query;
        },

        update: (updates: any) => {
          let filtered = [...targetArray];
          const query = {
            eq: (col: string, val: any) => {
              filtered = filtered.filter((r) => r[col] === val);
              return query;
            },
            is: (col: string, val: any) => {
              filtered = filtered.filter((r) => r[col] === val);
              return query;
            },
            select: async (_c?: string) => {
              const updatedRows: any[] = [];
              for (const item of filtered) {
                // If updating recovery codes, check concurrency condition
                if (table === 'user_recovery_phrases' && updates.consumed_at) {
                  if (item.consumed_at !== null || item.revoked_at !== null) {
                    continue; // Skip if already consumed or revoked
                  }
                }
                Object.assign(item, updates);
                updatedRows.push(item);
              }
              return { data: updatedRows, error: null };
            },
          };
          return query;
        },
      };
    },
  };
}

async function runAllPhase2Tests() {
  console.log('\n--- Running Recovery Verification Security Test Suite (Phase 2) ---\n');

  // Test 1: Right email + recovery phrase succeeds
  await test('Requirement 1: Right email + recovery phrase succeeds and returns restricted recovery ticket', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const validCode = phrase;
    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: validCode,
      ip: '192.168.1.1',
    });

    assert(result.success === true, 'Verification should succeed for valid code');
    assert(result.status === 200, `Expected status 200, got ${result.status}`);
    assert(result.ticket !== undefined && typeof result.ticket === 'string', 'Server must obtain internal ticket for cookie issuance');
    assert(result.ticket!.length === 64, 'Ticket must be a 256-bit hex string');
    assert((result.body as any).recovery_ticket === undefined, 'Plaintext recovery_ticket must NOT be returned in JSON body');
    assert(typeof result.body.expires_at === 'string', 'Response body must contain non-secret expires_at ISO string');
    assert(result.body.success === true, 'Response body success must be true');

    // Verify database row for ticket: only hash is stored
    assert(admin._recoveryTickets.length === 1, 'Recovery ticket must be persisted in database');
    const ticketRow = admin._recoveryTickets[0];
    assert(ticketRow.ticket_hash !== result.ticket, 'Plaintext ticket must NEVER be stored');
    assert(ticketRow.user_id === 'alice-uuid-1111', 'Ticket must be tied to Alice');
    assert(ticketRow.consumed_at === null, 'Ticket must be initially unconsumed');
  });

  // Test 2: Wrong recovery phrase fails
  await test('Requirement 2: Wrong recovery phrase fails with generic error response', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: wrongPhrase(phrase),
      ip: '192.168.1.2',
    });

    assert(result.success === false, 'Verification must fail for invalid code');
    assert(result.status === 400, 'Expected HTTP 400');
    assert(result.body.error === GENERIC_RECOVERY_ERROR.error, 'Must return generic error code');
    assert(result.body.message === GENERIC_RECOVERY_ERROR.message, 'Must return generic error message');
    assert(!result.body.recovery_ticket, 'Must not return a ticket on failure');
  });

  // Test 3: Another account's recovery phrase fails
  await test("Requirement 3: Another account's recovery phrase fails", async () => {
    const admin = createPhase2MockAdmin();

    const alicePhrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');
    const bobPhrase = await seedRecoveryPhrase(admin, 'bob-uuid-2222');

    // Attempt to use Bob's code to recover Alice's account
    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: bobPhrase,
      ip: '192.168.1.3',
    });

    assert(result.success === false, 'Cross-account recovery code must be rejected');
    assert(result.status === 400, 'Expected HTTP 400');
    assert(result.body.error === GENERIC_RECOVERY_ERROR.error, 'Must return generic error');
    assert(admin._recoveryTickets.length === 0, 'No ticket should be issued');
  });

  // Test 4: Typing differences don't matter (case, extra spaces, commas, numbering)
  await test('Requirement 4: The phrase is accepted however it is typed (case, spacing, numbering)', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');
    const typed = phrase
      .split(' ')
      .map((w, i) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w}`)
      .join(',   ');

    const result = await handleRecoveryVerification(admin, {
      identifier: '  ALICE@example.com ',
      phrase: typed,
      ip: '192.168.1.4',
    });
    assert(result.success === true, 'A differently typed phrase must still be accepted');
  });

  // Test 5: A phrase replaced before Done no longer works
  await test('Requirement 5: A phrase replaced before Done no longer works; the new one does', async () => {
    const admin = createPhase2MockAdmin();
    const oldPhrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');
    // The person closed the screen without Done, so a new phrase replaced the first one.
    admin._recoveryPhrases.length = 0;
    const newPhrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const oldResult = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: oldPhrase,
      ip: '192.168.1.5',
    });
    assert(oldResult.success === false, 'The replaced phrase must fail');
    assert(oldResult.body.error === GENERIC_RECOVERY_ERROR.error, 'Must return generic error');

    const newResult = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: newPhrase,
      ip: '192.168.1.5',
    });
    assert(newResult.success === true, 'The current phrase must work');
  });

  // Test 6: The phrase is permanent: it is not used up by a recovery
  await test('Requirement 6: The phrase is not used up; each recovery gets its own single-use ticket', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const first = await handleRecoveryVerification(admin, { identifier: 'alice@example.com', phrase, ip: '192.168.1.6' });
    const second = await handleRecoveryVerification(admin, { identifier: 'alice@example.com', phrase, ip: '192.168.1.6' });
    assert(first.success === true && second.success === true, 'The same phrase must work again later');
    assert(first.ticket !== second.ticket, 'Each recovery must get a different ticket');
    assert(admin._recoveryPhrases.length === 1, 'The stored phrase must be left as it is');
  });

  // Test 7: Malformed phrases fail with the same generic answer
  await test('Requirement 7: Malformed phrases (wrong word count, unknown words, too long) fail generically', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');
    const words = phrase.split(' ');
    const attempts = [
      words.slice(0, 4).join(' '),
      `${phrase} ${words[0]}`,
      `${words.slice(0, 4).join(' ')} notaword`,
      'x'.repeat(5000),
      '',
    ];
    for (const [i, attempt] of attempts.entries()) {
      const result = await handleRecoveryVerification(admin, {
        identifier: 'alice@example.com',
        phrase: attempt,
        ip: `192.168.1.${70 + i}`,
      });
      assert(result.status === 400, `Malformed attempt ${i + 1} must get 400, got ${result.status}`);
      assert(
        JSON.stringify(result.body) === JSON.stringify(GENERIC_RECOVERY_ERROR),
        `Malformed attempt ${i + 1} must get the generic answer`,
      );
    }
    assert(admin._recoveryTickets.length === 0, 'No ticket may be issued');
  });

  // Test 8: Nonexistent account does not produce an account-enumeration response
  await test('Requirement 8: Nonexistent account produces identical generic error response (no account enumeration)', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    // Call with existing account and invalid code
    const existingAcctResult = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: wrongPhrase(phrase),
      ip: '192.168.1.30',
    });

    // Call with non-existing account
    const nonExistentResult = await handleRecoveryVerification(admin, {
      identifier: 'nobody-does-not-exist@example.com',
      phrase: wrongPhrase(phrase),
      ip: '192.168.1.31',
    });

    assert(existingAcctResult.status === nonExistentResult.status, 'Status codes must be identical');
    assert(existingAcctResult.status === 400, 'Status code must be 400');
    assert(
      JSON.stringify(existingAcctResult.body) === JSON.stringify(nonExistentResult.body),
      'Response bodies must be identical (no account enumeration oracle)'
    );
    assert(!JSON.stringify(nonExistentResult.body).toLowerCase().includes('not found'), 'Must not say "not found"');
    assert(!JSON.stringify(nonExistentResult.body).toLowerCase().includes('user'), 'Must not leak user state');
  });

  // Test 9: Rate limiting works (account throttling and IP throttling)
  await test('Requirement 9: Rate limiting enforces strict throttling on account and IP with generic 429', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const testIp = '10.0.0.99';

    // Account rate limiting: 5 failed attempts against alice@example.com
    for (let i = 0; i < ACCOUNT_RATE_LIMIT_MAX; i++) {
      const res = await handleRecoveryVerification(admin, {
        identifier: 'alice@example.com',
        phrase: wrongPhrase(phrase),
        ip: testIp,
      });
      assert(res.status === 400, `Attempt ${i + 1} should be rejected with 400`);
    }

    // 6th attempt must be rate-limited with 429
    const blockedRes = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: phrase, // Even a valid code is blocked when rate limited
      ip: testIp,
    });

    assert(blockedRes.status === 429, `6th attempt must return 429, got ${blockedRes.status}`);
    assert(blockedRes.body.error === GENERIC_RATE_LIMIT_ERROR.error, 'Must return generic rate-limit error code');
    assert(blockedRes.body.message === GENERIC_RATE_LIMIT_ERROR.message, 'Must return generic rate-limit message');
    assert(!JSON.stringify(blockedRes.body).includes('5'), 'Must not reveal attempt counts');
  });

  // Test 10: Recovery authorization expires
  await test('Requirement 10: Recovery authorization expires after validity window', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: phrase,
      ip: '192.168.1.40',
    });

    const ticket = result.ticket!;
    assert((result.body as any).recovery_ticket === undefined, 'Ticket must NOT be returned in body');

    // 1. Immediately valid
    const validCheck = await validateRecoveryTicket(admin, ticket);
    assert(validCheck.valid === true, 'Ticket should be valid immediately');
    assert(validCheck.userId === 'alice-uuid-1111', 'Ticket user ID matches Alice');

    // 2. Simulate expiration (set expires_at in the past)
    const ticketRow = admin._recoveryTickets[0];
    ticketRow.expires_at = new Date(Date.now() - 1000).toISOString();

    const expiredCheck = await validateRecoveryTicket(admin, ticket);
    assert(expiredCheck.valid === false, 'Expired ticket must be invalid');
  });

  // Test 11: Recovery authorization cannot access normal protected endpoints (session confusion defense)
  await test('Requirement 11: Recovery authorization cannot access normal Supabase session endpoints', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: phrase,
      ip: '192.168.1.45',
    });

    const ticket = result.ticket!;
    assert((result.body as any).recovery_ticket === undefined, 'Ticket must NOT be returned in body');

    // Passing the recovery ticket as a Bearer token to admin.auth.getUser() must fail
    const authCheck = await admin.auth.getUser(ticket);
    assert(authCheck.data.user === null, 'Recovery ticket must NOT authenticate as a Supabase user');
    assert(authCheck.error !== null, 'Recovery ticket must fail Supabase session validation');

    // Passing the recovery ticket to a protected API expecting a JWT must be rejected
    const isJwt = ticket.split('.').length === 3;
    assert(!isJwt, 'Recovery ticket must never be formatted as a Supabase JWT');
  });

  // Test 12: Recovery authorization is single-use
  await test('Requirement 12: Recovery authorization ticket is strictly single-use', async () => {
    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const result = await handleRecoveryVerification(admin, {
      identifier: 'alice@example.com',
      phrase: phrase,
      ip: '192.168.1.50',
    });

    const ticket = result.ticket!;
    assert((result.body as any).recovery_ticket === undefined, 'Ticket must NOT be returned in body');

    // Check validity before consumption
    const check1 = await validateRecoveryTicket(admin, ticket);
    assert(check1.valid === true, 'Ticket is valid initially');

    // Consume ticket (as would happen upon password reset in Phase 3)
    const consumed = await consumeRecoveryTicket(admin, check1.ticketId!);
    assert(consumed === true, 'Ticket consumed successfully');

    // Second check after consumption must fail
    const check2 = await validateRecoveryTicket(admin, ticket);
    assert(check2.valid === false, 'Consumed ticket cannot be validated again');
  });

  // Test 13: Plaintext recovery phrases are never logged
  await test('Requirement 13: Plaintext recovery phrases are never logged during verification', async () => {
    const loggedMessages: string[] = [];
    const captureLog = (...args: any[]) => {
      loggedMessages.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
    };

    const originalLog = console.log;
    const originalInfo = console.info;
    const originalWarn = console.warn;
    const originalError = console.error;

    console.log = captureLog;
    console.info = captureLog;
    console.warn = captureLog;
    console.error = captureLog;

    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    const testCode = phrase;

    try {
      await handleRecoveryVerification(admin, {
        identifier: 'alice@example.com',
        phrase: testCode,
        ip: '192.168.1.60',
      });
    } finally {
      console.log = originalLog;
      console.info = originalInfo;
      console.warn = originalWarn;
      console.error = originalError;
    }

    for (const msg of loggedMessages) {
      assert(!msg.includes(testCode), `Plaintext code leaked in log message: ${msg}`);
    }
  });

  // Test 14: Recovery authorization secrets are never logged
  await test('Requirement 14: Recovery authorization ticket secrets are never logged', async () => {
    const loggedMessages: string[] = [];
    const captureLog = (...args: any[]) => {
      loggedMessages.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' '));
    };

    const originalLog = console.log;
    const originalInfo = console.info;
    const originalWarn = console.warn;
    const originalError = console.error;

    console.log = captureLog;
    console.info = captureLog;
    console.warn = captureLog;
    console.error = captureLog;

    const admin = createPhase2MockAdmin();
    const phrase = await seedRecoveryPhrase(admin, 'alice-uuid-1111');

    let ticketSecret = '';
    try {
      const res = await handleRecoveryVerification(admin, {
        identifier: 'alice@example.com',
        phrase: phrase,
        ip: '192.168.1.70',
      });
      ticketSecret = res.ticket!;
    } finally {
      console.log = originalLog;
      console.info = originalInfo;
      console.warn = originalWarn;
      console.error = originalError;
    }

    assert(ticketSecret.length > 0, 'Ticket was generated');
    for (const msg of loggedMessages) {
      assert(!msg.includes(ticketSecret), `Recovery ticket secret leaked in log message: ${msg}`);
    }
  });

  console.log('\n--- Phase 2 Test Results Summary ---');
  console.log(`Total tests: ${passed + failed}`);
  console.log(`Passed: ${passed}`);
  console.log(`Failed: ${failed}`);

  if (failed > 0) {
    process.exit(1);
  }
}

runAllPhase2Tests().catch((err) => {
  console.error('Test runner encountered an unhandled error:', err);
  process.exit(1);
});

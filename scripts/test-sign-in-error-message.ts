/**
 * Cancelled sign-in message (src/lib/signInReturnError.ts, useAuth.ts, Onboarding.tsx).
 *
 * Coming back from a cancelled Google or GitHub sign-in, the provider's error is in the address.
 * useAuth reads it and clears the address while the app is still loading, before the (lazily
 * loaded) sign-in screen exists, so the message used to be lost. useAuth now keeps it; the
 * sign-in screen reads it as it opens and clears it once open.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  KEEP_MS,
  keepSignInError,
  signInErrorFromAddress,
  signInErrorMessage,
  pendingSignInError,
  clearSignInError,
} from '../src/lib/signInReturnError';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${(err as Error).message}`);
  }
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const clean = { search: '', hash: '' };
const cancelled = {
  search: '?error=access_denied&error_code=access_denied&error_description=The+user+has+denied+your+application+access',
  hash: '',
};

test('1. the provider\'s error is read from the address (query or #fragment)', () => {
  const fromQuery = signInErrorFromAddress(cancelled);
  assert(fromQuery?.code === 'access_denied', `code: ${fromQuery?.code}`);
  assert(fromQuery?.description === 'The user has denied your application access', `description: ${fromQuery?.description}`);
  const fromHash = signInErrorFromAddress({ search: '', hash: '#error=server_error&error_description=Unable+to+exchange' });
  assert(fromHash?.code === 'server_error' && fromHash.description === 'Unable to exchange', 'hash read');
  assert(signInErrorFromAddress(clean) === null, 'no error, nothing read');
});

test('2. kept by useAuth, the error reaches the sign-in screen after the address is cleared', () => {
  keepSignInError({ code: 'access_denied', description: '' }, 1_000);
  const taken = pendingSignInError(clean, 3_000);
  assert(taken?.code === 'access_denied', 'the sign-in screen gets the kept error');
  assert(signInErrorMessage(taken) === 'Sign-in was cancelled.', `message: ${signInErrorMessage(taken)}`);
});

test('3. it shows once: reading is repeatable until the screen clears it', () => {
  keepSignInError({ code: 'access_denied', description: '' }, 1_000);
  assert(pendingSignInError(clean, 2_000)?.code === 'access_denied', 'first read');
  assert(pendingSignInError(clean, 2_000)?.code === 'access_denied', 'a second read while rendering still gets it');
  clearSignInError();
  assert(pendingSignInError(clean, 2_100) === null, 'after the screen clears it, nothing');
});

test('4. a stale error never shows later', () => {
  keepSignInError({ code: 'access_denied', description: '' }, 1_000);
  assert(pendingSignInError(clean, 1_000 + KEEP_MS + 1) === null, 'expired error is not shown');
  clearSignInError();
});

test('5. an error still in the address is used directly', () => {
  const taken = pendingSignInError(cancelled, 0);
  assert(taken?.code === 'access_denied', 'address error used');
});

test('6. wording: cancelled vs other errors', () => {
  assert(signInErrorMessage({ code: 'access_denied', description: 'anything' }) === 'Sign-in was cancelled.', 'access_denied');
  assert(signInErrorMessage({ code: '', description: 'The user cancelled the login' }) === 'Sign-in was cancelled.', 'cancel in description');
  assert(
    signInErrorMessage({ code: 'server_error', description: 'Unable to exchange external code' }) === 'Authentication error: Unable to exchange external code',
    'other errors keep the provider\'s description',
  );
  assert(signInErrorMessage({ code: 'server_error', description: '' }) === 'Authentication error: server_error', 'no description: the code');
});

test('7. wired: useAuth keeps sign-in errors before clearing the address; the screen takes them on open', () => {
  const useAuth = fs.readFileSync(path.resolve('src/hooks/useAuth.ts'), 'utf-8');
  const readAt = useAuth.indexOf('const returnedError = signInErrorFromAddress();');
  const cleanAt = useAuth.indexOf('cleanOAuthCallbackUrl();', readAt);
  assert(readAt > 0 && cleanAt > readAt, 'the error is read before the address is cleared');
  assert(useAuth.includes('if (!flowProv && returnedError) {\n        keepSignInError(returnedError);'), 'kept only for sign-ins, not repo connections');
  const onboarding = fs.readFileSync(path.resolve('src/Onboarding.tsx'), 'utf-8');
  assert(onboarding.includes('const [loadError] = useState(readSignInError);'), 'taken before the first paint');
  assert(onboarding.includes('const [emailError, setEmailError] = useState(loadError);'), 'shown from the start');
  assert(onboarding.includes('if (loadError) {\n      clearSignInError();'), 'cleared once the screen is open');
});

console.log(`\nCancelled sign-in message: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

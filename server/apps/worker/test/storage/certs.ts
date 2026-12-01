import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Throwaway TLS material for the FTP tests, made by the openssl CLI in a
 * temporary folder at suite start and removed at once (nothing is ever
 * committed): a CA and a leaf it signed for `ftp.example.com` and
 * 127.0.0.1, a second leaf of the same CA, a self-signed pair for the same
 * names, and an unrelated self-signed pair (another name). With
 * REQUIRE_INTEGRATION=1 a missing openssl fails the suite; without it the
 * suites skip.
 */

export const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasOpenssl && process.env['REQUIRE_INTEGRATION'] === '1') throw new Error('REQUIRE_INTEGRATION=1 but the openssl CLI is missing');

export interface TestPair {
  cert: string;
  key: string;
  /** SHA-256 of the certificate, lowercase hex (as the panel takes it, colons dropped). */
  sha256: string;
  /** As `openssl x509 -fingerprint -sha256` prints it. */
  opensslFingerprint: string;
}

export interface TestCerts {
  ca: TestPair;
  leaf: TestPair;
  sibling: TestPair;
  selfSigned: TestPair;
  unrelated: TestPair;
}

export const FTP_TEST_HOST = 'ftp.example.com';

const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];

function pair(dir: string, name: string): TestPair {
  const cert = readFileSync(join(dir, `${name}.pem`), 'utf8');
  const key = readFileSync(join(dir, `${name}.key`), 'utf8');
  const x509 = new X509Certificate(cert);
  const sha256 = x509.fingerprint256.replaceAll(':', '').toLowerCase();
  return { cert, key, sha256, opensslFingerprint: `SHA256 Fingerprint=${x509.fingerprint256}` };
}

export function makeTestCerts(): TestCerts {
  const dir = mkdtempSync(join(tmpdir(), 'ftp-certs-'));
  const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  try {
    const names = `subjectAltName=DNS:${FTP_TEST_HOST},IP:127.0.0.1`;
    writeFileSync(join(dir, 'leaf.ext'), `${names}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n`);
    run(['req', '-x509', ...EC, '-days', '1', '-subj', '/CN=Test CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', 'ca.key', '-out', 'ca.pem']);
    for (const name of ['leaf', 'sibling']) {
      run(['req', ...EC, '-subj', `/CN=${FTP_TEST_HOST}`, '-keyout', `${name}.key`, '-out', `${name}.csr`]);
      run(['x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'leaf.ext', '-out', `${name}.pem`]);
    }
    run(['req', '-x509', ...EC, '-days', '1', '-subj', `/CN=${FTP_TEST_HOST}`, '-addext', names, '-keyout', 'selfSigned.key', '-out', 'selfSigned.pem']);
    run(['req', '-x509', ...EC, '-days', '1', '-subj', '/CN=other.example.com', '-addext', 'subjectAltName=DNS:other.example.com', '-keyout', 'unrelated.key', '-out', 'unrelated.pem']);
    return { ca: pair(dir, 'ca'), leaf: pair(dir, 'leaf'), sibling: pair(dir, 'sibling'), selfSigned: pair(dir, 'selfSigned'), unrelated: pair(dir, 'unrelated') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

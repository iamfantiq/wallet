import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { makeTestSigning } from './certs';

/** Fresh keys on every run. Set on process.env so the test workers inherit them. */
export default function setup() {
  const s = makeTestSigning();
  const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
  Object.assign(process.env, {
    CARDS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    CARDS_DIGEST_KEY: randomBytes(32).toString('base64'),
    APPLE_WWDR_CERT: s.wwdr,
    APPLE_MEMBER_CERT: s.member.cert,
    APPLE_MEMBER_KEY: s.member.key,
    APPLE_GIFT_CERT: s.gift.cert,
    APPLE_GIFT_KEY: s.gift.key,
    GOOGLE_SERVICE_ACCOUNT_KEY: google.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    TEST_GOOGLE_PUBLIC_KEY: google.publicKey.export({ type: 'spki', format: 'pem' }),
  });
}

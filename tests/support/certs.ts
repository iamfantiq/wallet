import forge from 'node-forge';

/** Self-signed stand-ins. They prove the bundle is assembled and signed, not that Apple would accept it. */
function keys() {
  return forge.pki.rsa.generateKeyPair(2048);
}
function cert(
  subject: string,
  k: forge.pki.rsa.KeyPair,
  issuer?: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey },
) {
  const c = forge.pki.createCertificate();
  c.publicKey = k.publicKey;
  c.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(8))}`;
  c.validity.notBefore = new Date(Date.now() - 86_400_000);
  c.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  c.setSubject([
    { name: 'commonName', value: subject },
    { name: 'organizationName', value: 'TEST ONLY - NOT APPLE' },
  ]);
  c.setIssuer(issuer ? issuer.cert.subject.attributes : c.subject.attributes);
  c.setExtensions([{ name: 'basicConstraints', cA: !issuer }]);
  c.sign(issuer?.key ?? k.privateKey, forge.md.sha256.create());
  return c;
}
export function makeTestSigning() {
  const rootKeys = keys();
  const root = cert('TEST WWDR', rootKeys);
  const leaf = (name: string) => {
    const k = keys();
    return {
      cert: forge.pki.certificateToPem(cert(name, k, { cert: root, key: rootKeys.privateKey })),
      key: forge.pki.privateKeyToPem(k.privateKey),
    };
  };
  return {
    wwdr: forge.pki.certificateToPem(root),
    member: leaf('TEST Pass Type ID member'),
    gift: leaf('TEST Pass Type ID gift'),
  };
}

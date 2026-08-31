import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, redactSecret } from '../server/services/crypto/secretBox';

export async function testSecretBox() {
  console.log('Testing SecretBox AES-256-GCM encryption & decryption...');

  const originalPlaintext = JSON.stringify({
    accessToken: 'EAABwzL12345testToken',
    phoneNumberId: '109876543210',
  });

  // 1. Encrypt
  const encrypted = encryptSecret(originalPlaintext);
  assert(encrypted.startsWith('v1:'), 'Ciphertext must have v1 format prefix');
  const parts = encrypted.split(':');
  assert.equal(parts.length, 4, 'Ciphertext must contain version, iv, tag, and ciphertext');

  // 2. Decrypt
  const decrypted = decryptSecret(encrypted);
  assert.equal(decrypted, originalPlaintext, 'Decrypted plaintext must match original exactly');

  // 3. Tamper detection (tamper with tag)
  const tampered = `v1:${parts[1]}:00000000000000000000000000000000:${parts[3]}`;
  assert.throws(
    () => decryptSecret(tampered),
    /Unsupported state or unable to authenticate data|bad decrypt/i,
    'Tampered authentication tag must throw error'
  );

  // 4. Redaction
  const recordWithSecret = {
    id: 'chan_123',
    platform: 'whatsapp',
    credentialsEncrypted: encrypted,
    displayName: 'Main WhatsApp',
  };
  const redacted = redactSecret(recordWithSecret);
  assert.equal(redacted.credentialsEncrypted, '[REDACTED]', 'Secret field must be redacted');
  assert.equal(redacted.displayName, 'Main WhatsApp', 'Non-secret fields must remain');

  console.log(' SecretBox AES-256-GCM tests passed.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  testSecretBox().catch((err) => {
    console.error('SecretBox test failed:', err);
    process.exit(1);
  });
}

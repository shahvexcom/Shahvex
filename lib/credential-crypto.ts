import "server-only";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { decryptCredential as decryptVaultCredential } from "@/gateway/credential-decryption.cjs";
function secret() { return process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.AUTH_SECRET || "development-only-credential-key"; }
function key() { return createHash("sha256").update(secret()).digest(); }
export function encryptCredential(value: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${data.toString("base64")}`;
}
export function decryptCredential(value: string) {
  return decryptVaultCredential(value, secret());
}

// AES-256-GCM sealing for secrets kept in the database. WebCrypto only, so it runs on Workers.

const IV_BYTES = 12;

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

async function importKey(base64Key: string): Promise<CryptoKey> {
	let raw: Uint8Array<ArrayBuffer>;
	try {
		raw = fromBase64(base64Key.trim());
	} catch {
		throw new Error("The orders token key is not valid base64.");
	}
	if (raw.length !== 32) throw new Error("The orders token key must be 32 bytes.");
	return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Returns base64(iv + ciphertext). */
export async function seal(plain: string, base64Key: string): Promise<string> {
	const key = await importKey(base64Key);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const cipher = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain))
	);
	const out = new Uint8Array(IV_BYTES + cipher.length);
	out.set(iv);
	out.set(cipher, IV_BYTES);
	return toBase64(out);
}

export async function open(sealed: string, base64Key: string): Promise<string> {
	const key = await importKey(base64Key);
	let bytes: Uint8Array<ArrayBuffer>;
	try {
		bytes = fromBase64(sealed);
	} catch {
		throw new Error("The sealed value is not valid.");
	}
	if (bytes.length <= IV_BYTES) throw new Error("The sealed value is not valid.");
	try {
		const plain = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: bytes.slice(0, IV_BYTES) },
			key,
			bytes.slice(IV_BYTES)
		);
		return new TextDecoder().decode(plain);
	} catch {
		throw new Error("The sealed value could not be opened with this key.");
	}
}

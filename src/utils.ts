export const UPLOAD_CHUNK_CHARS = 1024; // base64 chars per command; multiple of 4, under Linux's 128KB per-arg limit
export const DOWNLOAD_CHUNK_BYTES = 1024; // raw bytes per read (multiple of 3)

export function shQuote(s: string): string {
    return `'${s.replace(/'/g, `'\\''`)}'`;
}
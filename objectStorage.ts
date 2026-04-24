/**
 * Object Storage abstraction
 * - On Vercel: uses @vercel/blob
 * - On Replit: uses Google Cloud Storage via the Replit sidecar
 *
 * Set STORAGE_PROVIDER=vercel in your Vercel environment variables.
 * On Replit it falls back to the GCS sidecar automatically.
 */

import { randomUUID } from "crypto";

const IS_VERCEL = process.env.STORAGE_PROVIDER === "vercel" || !!process.env.VERCEL;

export class ObjectNotFoundError extends Error {
  constructor() {
    super("Object not found");
    this.name = "ObjectNotFoundError";
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

// ---------------------------------------------------------------------------
// Vercel Blob helpers (only imported when needed to avoid bundling issues)
// ---------------------------------------------------------------------------

async function vercelBlobUploadUrl(): Promise<string> {
  // Vercel Blob presigned PUT equivalent: we return a token URL
  // The client should POST to /api/storage/uploads/request-url and then
  // use the returned uploadURL to PUT directly to Vercel Blob.
  const { put } = await import("@vercel/blob");
  // We create a placeholder object and return the URL for the client to upload to.
  // In practice for Vercel, the upload happens server-side or via client upload token.
  // Here we generate a unique key and let the client upload via the token API.
  const objectId = randomUUID();
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is not set");
  // Return a placeholder - in production you'd use Vercel's client upload pattern
  void put; // imported for type checking
  return `https://blob.vercel-storage.com/uploads/${objectId}`;
}

async function vercelBlobDownload(url: string): Promise<Response> {
  const res = await fetch(url);
  if (!res.ok) throw new ObjectNotFoundError();
  return res;
}

// ---------------------------------------------------------------------------
// Replit / GCS sidecar helpers
// ---------------------------------------------------------------------------

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

async function replitSignObjectURL({
  bucketName,
  objectName,
  method,
  ttlSec,
}: {
  bucketName: string;
  objectName: string;
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  ttlSec: number;
}): Promise<string> {
  const request = {
    bucket_name: bucketName,
    object_name: objectName,
    method,
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign object URL, errorcode: ${response.status}`,
    );
  }
  const { signed_url: signedURL } = (await response.json()) as {
    signed_url: string;
  };
  return signedURL;
}

function parseObjectPath(path: string): { bucketName: string; objectName: string } {
  if (!path.startsWith("/")) path = `/${path}`;
  const parts = path.split("/");
  if (parts.length < 3) throw new Error("Invalid path");
  return { bucketName: parts[1], objectName: parts.slice(2).join("/") };
}

// ---------------------------------------------------------------------------
// Unified ObjectStorageService
// ---------------------------------------------------------------------------

export class ObjectStorageService {
  getPublicObjectSearchPaths(): string[] {
    const pathsStr = process.env.PUBLIC_OBJECT_SEARCH_PATHS || "";
    const paths = pathsStr
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (!IS_VERCEL && paths.length === 0) {
      throw new Error("PUBLIC_OBJECT_SEARCH_PATHS not set");
    }
    return paths;
  }

  getPrivateObjectDir(): string {
    const dir = process.env.PRIVATE_OBJECT_DIR || "";
    if (!IS_VERCEL && !dir) throw new Error("PRIVATE_OBJECT_DIR not set");
    return dir;
  }

  normalizeObjectEntityPath(rawPath: string): string {
    if (IS_VERCEL) {
      // For Vercel, rawPath is already a blob URL; return it as-is or normalize
      if (rawPath.startsWith("https://")) return rawPath;
      return rawPath;
    }
    if (!rawPath.startsWith("https://storage.googleapis.com/")) return rawPath;
    const url = new URL(rawPath);
    const rawObjectPath = url.pathname;
    let objectEntityDir = this.getPrivateObjectDir();
    if (!objectEntityDir.endsWith("/")) objectEntityDir = `${objectEntityDir}/`;
    if (!rawObjectPath.startsWith(objectEntityDir)) return rawObjectPath;
    const entityId = rawObjectPath.slice(objectEntityDir.length);
    return `/objects/${entityId}`;
  }

  async getObjectEntityUploadURL(): Promise<string> {
    if (IS_VERCEL) {
      return vercelBlobUploadUrl();
    }
    // Replit GCS path
    const privateObjectDir = this.getPrivateObjectDir();
    const objectId = randomUUID();
    const fullPath = `${privateObjectDir}/uploads/${objectId}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    return replitSignObjectURL({ bucketName, objectName, method: "PUT", ttlSec: 900 });
  }

  async searchPublicObject(filePath: string): Promise<{ url: string } | null> {
    if (IS_VERCEL) {
      // On Vercel, public objects are served directly via BLOB_BASE_URL or similar
      const base = process.env.PUBLIC_BLOB_BASE_URL;
      if (!base) return null;
      const url = `${base.replace(/\/$/, "")}/${filePath}`;
      const res = await fetch(url, { method: "HEAD" });
      if (!res.ok) return null;
      return { url };
    }
    // Replit GCS
    const { Storage } = await import("@google-cloud/storage");
    const client = new Storage({
      credentials: {
        audience: "replit",
        subject_token_type: "access_token",
        token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
        type: "external_account",
        credential_source: {
          url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
          format: { type: "json", subject_token_field_name: "access_token" },
        },
        universe_domain: "googleapis.com",
      } as Parameters<typeof Storage>[0]["credentials"],
      projectId: "",
    });
    for (const searchPath of this.getPublicObjectSearchPaths()) {
      const fullPath = `${searchPath}/${filePath}`;
      const { bucketName, objectName } = parseObjectPath(fullPath);
      const file = client.bucket(bucketName).file(objectName);
      const [exists] = await file.exists();
      if (exists) return { url: `https://storage.googleapis.com/${bucketName}/${objectName}` };
    }
    return null;
  }

  async downloadObjectByUrl(url: string): Promise<Response> {
    if (IS_VERCEL) {
      return vercelBlobDownload(url);
    }
    // Replit: fetch the GCS URL directly (relies on object being public or signed)
    const res = await fetch(url);
    if (!res.ok) throw new ObjectNotFoundError();
    return res;
  }

  async getObjectEntityFile(objectPath: string): Promise<{ url: string; bucketName?: string; objectName?: string }> {
    if (!objectPath.startsWith("/objects/")) throw new ObjectNotFoundError();

    if (IS_VERCEL) {
      // On Vercel, reconstruct blob URL
      const base = process.env.PUBLIC_BLOB_BASE_URL || "";
      const entityId = objectPath.slice("/objects/".length);
      const url = `${base.replace(/\/$/, "")}/${entityId}`;
      return { url };
    }

    // Replit GCS
    const { Storage } = await import("@google-cloud/storage");
    const client = new Storage({
      credentials: {
        audience: "replit",
        subject_token_type: "access_token",
        token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
        type: "external_account",
        credential_source: {
          url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
          format: { type: "json", subject_token_field_name: "access_token" },
        },
        universe_domain: "googleapis.com",
      } as Parameters<typeof Storage>[0]["credentials"],
      projectId: "",
    });
    const parts = objectPath.slice(1).split("/");
    const entityId = parts.slice(1).join("/");
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith("/")) entityDir = `${entityDir}/`;
    const { bucketName, objectName } = parseObjectPath(`${entityDir}${entityId}`);
    const file = client.bucket(bucketName).file(objectName);
    const [exists] = await file.exists();
    if (!exists) throw new ObjectNotFoundError();
    return {
      url: `https://storage.googleapis.com/${bucketName}/${objectName}`,
      bucketName,
      objectName,
    };
  }
}

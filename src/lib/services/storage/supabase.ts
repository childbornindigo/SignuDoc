import { type EnvSource } from "../../utils/env.ts";
import { ServiceConfigurationError } from "../service-config.ts";
import {
  type StorageObject,
  type StorageObjectHead,
  type StorageObjectRef,
  type StorageObjectStream,
  StorageObjectNotFoundError,
  type StorageService,
  normalizeStorageKey,
} from "./types.ts";

// WO-flex2-dee-100 (v2): the sealed PDFs live in Supabase Storage, the file store we already run, instead of adding
// Vercel Blob as another vendor. The contract is the same StorageService the blob and local drivers implement, so
// nothing above this file knows which store answered. The bucket is created on first use (private), and the service
// role key never leaves the server: these calls are made from server code only.

const DEFAULT_BUCKET = "signudoc";

type CreateSupabaseStorageServiceOptions = {
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  bucket?: string;
};

export function createSupabaseStorageService({
  env = process.env,
  fetchImpl = fetch,
  bucket,
}: CreateSupabaseStorageServiceOptions = {}): StorageService {
  const baseUrl = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SERVICE_KEY ?? "").trim();
  const bucketName = (bucket ?? env.SUPABASE_STORAGE_BUCKET ?? DEFAULT_BUCKET).trim() || DEFAULT_BUCKET;

  if (!baseUrl || !serviceKey) {
    throw new ServiceConfigurationError("Supabase storage", ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  }

  const objectUrl = (key: string) =>
    `${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}/${key.split("/").map(encodeURIComponent).join("/")}`;

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${serviceKey}`,
    apikey: serviceKey,
    ...extra,
  });

  let bucketReady: Promise<void> | null = null;
  // Creating the bucket is idempotent enough to try once per process: a 400/409 means it is already there.
  const ensureBucket = () =>
    (bucketReady ??= (async () => {
      const res = await fetchImpl(`${baseUrl}/storage/v1/bucket`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ id: bucketName, name: bucketName, public: false }),
      });
      if (!res.ok && res.status !== 409) {
        const detail = (await res.text()).slice(0, 200);
        if (!/already exists/i.test(detail)) {
          throw new Error(`Supabase storage bucket "${bucketName}" could not be created: ${res.status} ${detail}`);
        }
      }
    })());

  const notFound = (res: Response, key: string): never => {
    if (res.status === 404 || res.status === 400) throw new StorageObjectNotFoundError(key);
    throw new Error(`Supabase storage ${res.status} for ${key}`);
  };

  return {
    async putObject({ body, contentType, key, keepExisting }) {
      await ensureBucket();
      const normalizedKey = normalizeStorageKey(key);
      const res = await fetchImpl(objectUrl(normalizedKey), {
        method: "POST",
        headers: authHeaders({
          "content-type": contentType,
          // Without x-upsert a second write is refused; with it the object is replaced. `keepExisting` wants the refusal.
          ...(keepExisting ? {} : { "x-upsert": "true" }),
        }),
        body: body as unknown as BodyInit,
      });
      if (res.ok) return { bucketName, key: normalizedKey };
      if (keepExisting && (res.status === 409 || /already exists|duplicate/i.test((await res.text()).slice(0, 200)))) {
        return { bucketName, key: normalizedKey };
      }
      throw new Error(`Supabase storage put failed for ${normalizedKey}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    },

    async getObject(key) {
      await ensureBucket();
      const normalizedKey = normalizeStorageKey(key);
      const res = await fetchImpl(objectUrl(normalizedKey), { headers: authHeaders() });
      if (!res.ok) notFound(res, normalizedKey);
      const body = new Uint8Array(await res.arrayBuffer());
      return {
        bucketName,
        key: normalizedKey,
        body,
        contentLength: body.byteLength,
        contentType: res.headers.get("content-type") ?? undefined,
        etag: res.headers.get("etag") ?? undefined,
      } satisfies StorageObject;
    },

    async getObjectStream(key) {
      await ensureBucket();
      const normalizedKey = normalizeStorageKey(key);
      const res = await fetchImpl(objectUrl(normalizedKey), { headers: authHeaders() });
      if (!res.ok || !res.body) notFound(res, normalizedKey);
      return {
        bucketName,
        key: normalizedKey,
        contentLength: Number(res.headers.get("content-length") ?? 0) || undefined,
        contentType: res.headers.get("content-type") ?? undefined,
        stream: res.body as ReadableStream<Uint8Array>,
      } satisfies StorageObjectStream;
    },

    async headObject(key) {
      await ensureBucket();
      const normalizedKey = normalizeStorageKey(key);
      const res = await fetchImpl(objectUrl(normalizedKey), { method: "HEAD", headers: authHeaders() });
      if (res.status === 404 || res.status === 400) {
        return { bucketName, key: normalizedKey, exists: false } satisfies StorageObjectHead;
      }
      if (!res.ok) throw new Error(`Supabase storage head failed for ${normalizedKey}: ${res.status}`);
      return {
        bucketName,
        key: normalizedKey,
        exists: true,
        contentLength: Number(res.headers.get("content-length") ?? 0) || undefined,
        contentType: res.headers.get("content-type") ?? undefined,
        etag: res.headers.get("etag") ?? undefined,
      } satisfies StorageObjectHead;
    },

    async deleteObject(key) {
      await ensureBucket();
      const normalizedKey = normalizeStorageKey(key);
      const res = await fetchImpl(`${baseUrl}/storage/v1/object/${encodeURIComponent(bucketName)}`, {
        method: "DELETE",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ prefixes: [normalizedKey] }),
      });
      // Deleting what is not there is not an error: callers treat delete as idempotent.
      if (!res.ok && res.status !== 404) {
        throw new Error(`Supabase storage delete failed for ${normalizedKey}: ${res.status}`);
      }
    },
  } satisfies StorageService;
}

/**
 * A signed URL the browser PUTs one PDF straight to (WO-flex-dee-293). Same idea as the Blob branch of
 * `issueApiUpload`: the API is capped at 4.5 MB per request, so anything larger goes around it. The token is minted
 * with the service role key, scoped to one object in one bucket, and expires with the URL.
 *
 * Supabase answers `POST /storage/v1/object/upload/sign/<bucket>/<key>` with a relative `{url}`; it is returned
 * absolute so the caller has one contract whichever driver issued it.
 */
export async function issueSupabaseUploadUrl({
  env = process.env,
  fetchImpl = fetch,
  key,
  ttlSeconds = 600,
}: {
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  key: string;
  ttlSeconds?: number;
}): Promise<{ bucketName: string; expiresAt: string; key: string; url: string }> {
  const baseUrl = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SERVICE_KEY ?? "").trim();
  const bucketName = (env.SUPABASE_STORAGE_BUCKET ?? DEFAULT_BUCKET).trim() || DEFAULT_BUCKET;

  if (!baseUrl || !serviceKey) {
    throw new ServiceConfigurationError("Supabase storage", ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  }

  const normalizedKey = normalizeStorageKey(key);
  // The bucket is created on first use, exactly as the storage service does: signing into a bucket that does not exist
  // would hand the caller a URL that fails on PUT. 400/409 with "already exists" is the idempotent answer.
  const bucketRes = await fetchImpl(`${baseUrl}/storage/v1/bucket`, {
    method: "POST",
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, "content-type": "application/json" },
    body: JSON.stringify({ id: bucketName, name: bucketName, public: false }),
  });
  if (!bucketRes.ok && bucketRes.status !== 409 && !/already exists/i.test((await bucketRes.text()).slice(0, 200))) {
    throw new Error(`Supabase storage bucket "${bucketName}" could not be created: ${bucketRes.status}`);
  }

  const res = await fetchImpl(
    `${baseUrl}/storage/v1/object/upload/sign/${encodeURIComponent(bucketName)}/${normalizedKey.split("/").map(encodeURIComponent).join("/")}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
    },
  );
  if (!res.ok) {
    throw new Error(`Supabase signed upload URL failed for ${normalizedKey}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
  const body = (await res.json().catch(() => ({}))) as { url?: unknown };
  const relative = typeof body.url === "string" ? body.url : "";
  if (!relative) {
    throw new Error(`Supabase signed upload URL response carried no url for ${normalizedKey}`);
  }

  return {
    bucketName,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    key: normalizedKey,
    url: relative.startsWith("http") ? relative : `${baseUrl}/storage/v1${relative.startsWith("/") ? "" : "/"}${relative}`,
  };
}

export type { StorageObjectRef };

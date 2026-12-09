import { randomUUID } from "node:crypto";

import {
  issueSignedToken,
  presignUrl,
  type IssuedSignedToken,
} from "@vercel/blob";

import {
  buildPendingUploadPrefix,
  isPendingUploadKey,
} from "../services/storage-keys.ts";
import { resolveStorageDriver } from "../services/storage/driver.ts";
import { issueSupabaseUploadUrl } from "../services/storage/supabase.ts";
import { MAX_UPLOAD_SIZE_BYTES } from "../types/domain.ts";

// Large PDFs for the API. A request to a Vercel Function is capped at
// 4.5 MB, so a bigger file goes straight to Vercel Blob: the API hands out a
// signed URL good for one PUT of one PDF, the caller uploads to it, and then
// names the upload when it creates the envelope. The file is read back and
// checked like any other upload. One that is never used is deleted by Blob
// after a day. This is the same signed-URL mechanism the web app's upload
// page uses.

const UPLOAD_URL_LIFETIME_MS = 10 * 60 * 1000;
const PENDING_UPLOAD_TTL_DAYS = 1;

type IssueToken = (options: {
  allowedContentTypes: string[];
  maximumSizeInBytes: number;
  operations: ["put"];
  pathname: string;
  validUntil: number;
}) => Promise<IssuedSignedToken>;

type Presign = typeof presignUrl;

export type ApiUpload = {
  expiresAt: string;
  headers: Record<string, string>;
  maxBytes: number;
  method: "PUT";
  uploadId: string;
  url: string;
};

export function pendingUploadKeyFor(
  userId: string,
  uploadId: string,
): string | null {
  const key = `${buildPendingUploadPrefix(userId)}${uploadId}.pdf`;

  return isPendingUploadKey(key, userId) ? key : null;
}

type IssueSupabaseUpload = (input: { key: string }) => Promise<{ url: string }>;

export async function issueApiUpload(
  userId: string,
  {
    driver = resolveStorageDriver(),
    issueSupabaseUpload = (input: { key: string }) => issueSupabaseUploadUrl({ key: input.key }),
    issueToken = issueSignedToken,
    now = Date.now(),
    presign = presignUrl,
  }: {
    driver?: string;
    issueSupabaseUpload?: IssueSupabaseUpload;
    issueToken?: IssueToken;
    now?: number;
    presign?: Presign;
  } = {},
): Promise<ApiUpload> {
  const uploadId = randomUUID();
  const pathname = pendingUploadKeyFor(userId, uploadId);

  if (!pathname) {
    throw new Error("Could not build an upload path for this account.");
  }

  const validUntil = now + UPLOAD_URL_LIFETIME_MS;

  // WO-flex-dee-293: a Supabase-backed install signs its own upload URL, with the same response shape as Blob, so
  // direct-upload.ts and the envelope route keep one contract. The signed URL accepts one PUT of one PDF.
  if (driver === "supabase") {
    const signed = await issueSupabaseUpload({ key: pathname });

    return {
      expiresAt: new Date(validUntil).toISOString(),
      headers: { "content-type": "application/pdf" },
      maxBytes: MAX_UPLOAD_SIZE_BYTES,
      method: "PUT",
      uploadId,
      url: signed.url,
    };
  }

  const token = await issueToken({
    allowedContentTypes: ["application/pdf"],
    maximumSizeInBytes: MAX_UPLOAD_SIZE_BYTES,
    operations: ["put"],
    pathname,
    validUntil,
  });
  const { presignedUrl } = await presign(token, {
    access: "private",
    addRandomSuffix: false,
    allowedContentTypes: ["application/pdf"],
    allowOverwrite: false,
    maximumSizeInBytes: MAX_UPLOAD_SIZE_BYTES,
    operation: "put",
    pathname,
    ttlDays: PENDING_UPLOAD_TTL_DAYS,
    validUntil,
  });

  return {
    expiresAt: new Date(validUntil).toISOString(),
    headers: { "content-type": "application/pdf" },
    maxBytes: MAX_UPLOAD_SIZE_BYTES,
    method: "PUT",
    uploadId,
    url: presignedUrl,
  };
}

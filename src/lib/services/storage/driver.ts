import { type EnvSource } from "../../utils/env.ts";

// Which storage the app uses. Kept free of the drivers themselves so the
// request proxy can ask without loading them.

export type StorageDriver = "azure" | "blob" | "local" | "supabase";

/** True when a Vercel Blob store is connected to the project. */
export function hasBlobCredentials(env: EnvSource = process.env): boolean {
  return Boolean(
    env.BLOB_READ_WRITE_TOKEN?.trim() || env.BLOB_STORE_ID?.trim(),
  );
}

/**
 * - "azure": Azure Blob Storage. Only with STORAGE_DRIVER=azure: the Azure
 *   variables are common names other tooling sets too, and picking them up
 *   by themselves could switch an install away from the store its documents
 *   are in.
 * - "blob": Vercel Blob. Chosen automatically once a Blob store is connected
 *   to the project, and always on Vercel, where there is no disk to keep
 *   files on.
 * - "local": files on this machine's disk. The default everywhere else.
 *
 * STORAGE_DRIVER overrides the choice.
 */
export function resolveStorageDriver(
  env: EnvSource = process.env,
): StorageDriver {
  const configuredDriver = env.STORAGE_DRIVER?.trim().toLowerCase();

  if (
    configuredDriver === "azure" ||
    configuredDriver === "blob" ||
    configuredDriver === "local" ||
    configuredDriver === "supabase"
  ) {
    return configuredDriver;
  }

  if (configuredDriver) {
    throw new Error(
      `Unknown STORAGE_DRIVER "${configuredDriver}". Use "azure", "blob", "local" or "supabase", or leave it unset.`,
    );
  }

  return hasBlobCredentials(env) || env.VERCEL === "1" ? "blob" : "local";
}

/**
 * True when the browser can send a PDF straight to storage instead of
 * through the app. Vercel caps a request to the app at 4.5 MB, far below the
 * upload limit, so on Vercel Blob this is the only way a larger PDF gets in.
 */
export function supportsDirectUploads(env: EnvSource = process.env): boolean {
  // WO-flex-dee-293: a Supabase-backed install can hand out a signed upload URL just like Blob can, so a PDF over
  // the 4.5 MB function cap still reaches the app without passing through a function body. A local install cannot:
  // it has no store to sign against, and keeps the 404 that says so.
  const driver = resolveStorageDriver(env);

  return driver === "blob" || driver === "supabase";
}

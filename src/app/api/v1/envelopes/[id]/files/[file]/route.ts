import { apiError } from "@/lib/api/http";
import { handleApi } from "@/lib/api/route";
import { createDownloadResponse } from "@/lib/download-response";
import {
  getSenderEnvelopeDownload,
  getSenderSignedSoFarDownload,
} from "@/lib/downloads";

type Context = { params: Promise<{ file: string; id: string }> };

const FILE_TYPES = { certificate: "evidence", signed: "signed" } as const;

// The signed PDF (once completed) or the certificate of completion (once
// completed, declined or voided). signed-so-far is the document with the marks
// of everyone who has finished signing, while others are still to sign.
export async function GET(request: Request, context: Context) {
  const { file, id } = await context.params;

  return handleApi(
    request,
    "read",
    "api_envelope_file_failure",
    async ({ actor }) => {
      if (file === "signed-so-far") {
        return createDownloadResponse(
          await getSenderSignedSoFarDownload(actor.userId, id),
        );
      }

      // Own keys only, so a name like "constructor" is a 404 too.
      const type = Object.hasOwn(FILE_TYPES, file)
        ? FILE_TYPES[file as keyof typeof FILE_TYPES]
        : undefined;

      if (!type) {
        return apiError(
          404,
          "not_found",
          "Ask for files/signed, files/signed-so-far or files/certificate.",
        );
      }

      return createDownloadResponse(
        await getSenderEnvelopeDownload(actor.userId, id, type),
      );
    },
  );
}

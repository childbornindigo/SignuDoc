import { NextResponse } from "next/server";

import { requireVerifiedSenderSession } from "@/lib/auth/route-session";
import { getDb } from "@/lib/db/connection";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";
import {
  saveSignerPhone,
  SignerTextError,
  textSigningLink,
} from "@/lib/signer-text";

type Context = { params: Promise<{ id: string; signerId: string }> };

export async function POST(request: Request, context: Context) {
  const session = await requireVerifiedSenderSession(request);

  if (session instanceof Response) return session;

  const { id, signerId } = await context.params;
  const limited = await applyRateLimit({
    category: "envelope_nudge",
    key: buildRateLimitKey(["signer-text", session.user.id, id]),
    limit: 100,
    request,
    userId: session.user.id,
    windowMs: 60 * 60 * 1000,
  });

  if (limited) return limited;

  const body = (await request.json().catch(() => null)) as {
    phone?: unknown;
    send?: unknown;
  } | null;

  if (typeof body?.phone !== "string" || body.phone.length > 40) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  try {
    if (body.send === true) {
      return NextResponse.json(
        await textSigningLink(
          {
            envelopeId: id,
            phone: body.phone,
            senderEmail: session.user.email,
            senderName: session.user.name?.trim() || session.user.email,
            signerId,
            userId: session.user.id,
          },
          { database: getDb() },
        ),
      );
    }

    return NextResponse.json({
      phone: await saveSignerPhone(session.user.id, id, signerId, body.phone),
    });
  } catch (error) {
    if (error instanceof SignerTextError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode },
      );
    }

    logRouteError(error, {
      category: "envelope_nudge_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while texting a signing link.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "Unable to send the text." },
      { status: 500 },
    );
  }
}

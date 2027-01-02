"use client";

import { useState } from "react";

import { createSavedPhone } from "@/lib/phone-box";

export function SignerText(props: {
  canSend: boolean;
  /** A draft only saves the number: the whole envelope is sent at once. */
  numberOnly?: boolean;
  envelopeId: string;
  initialPhone?: string;
  signerId: string;
}) {
  const [phone, setPhone] = useState(props.initialPhone ?? "");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved] = useState(() => createSavedPhone(props.initialPhone ?? ""));

  async function post(send: boolean) {
    setBusy(true);
    setStatus("");
    // Kept before the answer, so a second edit made meanwhile is still saved.
    saved.keep(phone);

    try {
      const response = await fetch(
        `/api/envelopes/${encodeURIComponent(props.envelopeId)}/signers/${encodeURIComponent(props.signerId)}/text`,
        {
          body: JSON.stringify({ phone, send }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!response.ok) saved.forget();

      setStatus(
        response.ok
          ? send
            ? "Text sent."
            : "Number saved."
          : (payload?.error ?? "That did not work. Try again."),
      );
    } catch {
      saved.forget();
      setStatus("That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <input
        aria-label="Phone number"
        className="field-input min-w-0 flex-1"
        inputMode="tel"
        onBlur={() => {
          if (saved.needsSave(phone)) void post(false);
        }}
        onChange={(event) => setPhone(event.target.value)}
        placeholder="Mobile number"
        type="tel"
        value={phone}
      />
      {props.numberOnly ? null : (
        <button
          className="btn-quiet"
          disabled={busy || !props.canSend || phone.trim() === ""}
          onClick={() => void post(true)}
          type="button"
        >
          Send by text
        </button>
      )}
      {status ? (
        <p className="w-full text-sm text-(--secondary)" role="status">
          {status}
        </p>
      ) : null}
    </div>
  );
}

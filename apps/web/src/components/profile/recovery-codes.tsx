import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { descargarBlob } from "@/lib/download";

/** F10-PASSKEY — los códigos de respaldo, la única vez que se ven. */
export function RecoveryCodes({
  codes,
  email,
  onDone,
}: {
  codes: string[];
  /** De quién son: encabeza el archivo que se descarga. */
  email: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  const download = () => {
    const text = [t("auth.passkeys.codes.fileHeading", { email }), "", ...codes, ""].join("\r\n");
    void descargarBlob(
      new Blob([text], { type: "text/plain;charset=utf-8" }),
      t("auth.passkeys.codes.fileName"),
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">{t("auth.passkeys.codes.body")}</p>
      <ul
        data-testid="recovery-codes"
        className="grid gap-x-6 gap-y-2 rounded-md border border-border bg-muted/40 p-4 font-mono sm:grid-cols-2"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      {copy === "failed" && (
        <p role="alert" className="text-destructive text-sm">
          {t("auth.passkeys.codes.copyFailed")}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => void copyAll()}>
          <span aria-live="polite">
            {t(copy === "copied" ? "auth.passkeys.codes.copied" : "auth.passkeys.codes.copy")}
          </span>
        </Button>
        <Button type="button" variant="outline" onClick={download}>
          {t("auth.passkeys.codes.download")}
        </Button>
        <Button type="button" onClick={onDone}>
          {t("auth.passkeys.codes.done")}
        </Button>
      </DialogFooter>
    </div>
  );
}

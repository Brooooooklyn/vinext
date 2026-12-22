"use client";

import { useEffect, useState } from "react";

export function CopyLinkButton() {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="button button-quiet"
      onClick={() => navigator.clipboard.writeText(location.href).then(() => setCopied(true))}
      data-testid="copy-link"
    >
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}

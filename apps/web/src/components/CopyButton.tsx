"use client";

import { useState } from "react";
import styles from "./CopyButton.module.css";

/** Copies the given text to the clipboard and says Copied for a moment. */
export default function CopyButton({
  text,
  label = "Copy",
}: {
  readonly text: string;
  readonly label?: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(done, done);
    } else {
      done();
    }
  };

  return (
    <button type="button" className={styles.copy} onClick={copy} aria-live="polite">
      {copied ? "Copied" : label}
    </button>
  );
}

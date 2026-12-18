import type { CheckStatus } from "@/lib/records";
import { statusWord } from "@/lib/records";
import styles from "./Status.module.css";

/** A status is always a word with a shape: dot, square or ring. */
export default function Status({ status }: { readonly status: CheckStatus }) {
  return (
    <span className={styles.status} data-status={status}>
      <span className={styles.dot} aria-hidden="true" />
      {statusWord(status)}
    </span>
  );
}

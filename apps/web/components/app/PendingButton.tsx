"use client";

import { useFormStatus } from "react-dom";

/**
 * A submit button that shows it is working while its form's server action runs (a store or ad sync
 * can take ~20 seconds), and can't be pressed again meanwhile.
 */
export function PendingButton({ label, pendingLabel, className }: { label: string; pendingLabel: string; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}

import { Card, Pill } from "@/components/ui";
import type { ParserRun, ParserVerdict, ParserLine } from "@/lib/argumentParsers";

// Comparative view: each of the three parsers' reading of an argument and the
// resolution verdict it yields, rendered as a card per parser.

function VerdictPill({ verdict }: { verdict: ParserVerdict }) {
  switch (verdict.kind) {
    case "valid":
      return <Pill tone="for">valid ✓</Pill>;
    case "countermodel":
    case "saturated":
      return <Pill tone="against">invalid ✗</Pill>;
    case "unknown":
      return <Pill tone="accent">inconclusive</Pill>;
    case "incomplete":
      return <Pill tone="neutral">incomplete</Pill>;
    case "error":
      return <Pill tone="against">parse error</Pill>;
  }
}

function verdictDetail(verdict: ParserVerdict): string {
  switch (verdict.kind) {
    case "valid":
      return `Negating the conclusion and resolving derives the empty clause □${
        verdict.logic === "first-order" ? " (unifying at each step)" : ""
      }.`;
    case "countermodel":
      return "An assignment satisfies every premise but makes the conclusion false — a countermodel.";
    case "saturated":
      return "Resolution ran to completion without deriving □ — the premises do not entail the conclusion.";
    case "unknown":
      return "The search hit its resource bound before terminating; first-order validity is only semi-decidable, so no verdict is reported.";
    case "incomplete":
      return `This parser could not read every statement (${verdict.reason}), so no proof was attempted.`;
    case "error":
      return verdict.message;
  }
}

function LineRow({ tag, line }: { tag: string; line: ParserLine }) {
  return (
    <div className="flex gap-3 py-1">
      <span className="w-6 shrink-0 text-accent">{tag}</span>
      <div className="min-w-0">
        <div className="truncate text-muted">{line.text}</div>
        {line.formula ? (
          <div className="font-mono text-xs text-ink">{line.formula}</div>
        ) : (
          <div className="font-mono text-xs text-[var(--against)]">— {line.error}</div>
        )}
      </div>
    </div>
  );
}

function ParserCard({ run }: { run: ParserRun }) {
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <Pill tone="neutral">{run.label}</Pill>
        <VerdictPill verdict={run.verdict} />
      </div>
      <div className="text-sm">
        {run.premises.map((p, i) => (
          <LineRow key={i} tag={`P${i + 1}`} line={p} />
        ))}
        <div className="mt-1 border-t border-line pt-1">
          <LineRow tag="∴" line={run.conclusion} />
        </div>
      </div>
      <p className="mt-3 text-xs text-muted">{verdictDetail(run.verdict)}</p>
    </Card>
  );
}

export function ParserResolutions({ runs }: { runs: ParserRun[] }) {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {runs.map((run) => (
        <ParserCard key={run.parser} run={run} />
      ))}
    </div>
  );
}

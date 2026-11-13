import { NextResponse } from "next/server";
import { recommendArgument } from "@/lib/logic/argument";

// POST /api/argument   { text: string }  ->  { argument: NlArgument | null }
//
// Natural-language argument recommender for the argument builder (docs/PLAN.md §9):
// from the conclusion's plain-English text, propose the premises of a short,
// deductively valid argument for it — in plain English, no formalization needed.
// POST (not GET) so the claim text stays out of the URL and the SmolLM2 call + HF
// token never cross into the client bundle — the model runs only here. A null
// argument means neither SmolLM2 nor the offline heuristic produced any premises.
export async function POST(req: Request) {
  let text = "";
  try {
    const body = await req.json();
    text = String(body?.text ?? "");
  } catch {
    // malformed body — treated as empty text below
  }
  text = text.slice(0, 1000);

  const argument = await recommendArgument(text);
  return NextResponse.json({ argument });
}

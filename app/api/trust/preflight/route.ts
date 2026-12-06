import { NextRequest, NextResponse } from "next/server";
import { executePaidPreflightFlow } from "@/lib/x402-preflight-service";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: NextRequest): Promise<NextResponse> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, code: 400, errorCode: "INVALID_BODY", error: "Unable to read request body." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, code: 413, errorCode: "BODY_TOO_LARGE", error: "Request body exceeds 16KB limit." },
      { status: 413, headers: { "cache-control": "no-store" } },
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawText);
  } catch {
    return NextResponse.json(
      { ok: false, code: 400, errorCode: "INVALID_JSON", error: "Request body must be valid JSON." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const paymentHeader =
    request.headers.get("x-payment") ??
    request.headers.get("payment-signature") ??
    null;

  const result = await executePaidPreflightFlow({
    resourceUrl: `${request.nextUrl.origin}/api/trust/preflight`,
    rawBody: parsedBody,
    paymentHeader,
  });

  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.headers,
  });
}

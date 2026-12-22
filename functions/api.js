const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwerFCUN3cZAX8haf9yuPu4oTD2953KYNP1WJcgRlppV1bw4NBdR8rg7JYq1nnSESnHGw/exec";
const ALLOWED_METHODS = new Set([
  "getAppConfig", "confirmApplicant", "submitClaim", "getMyClaims",
  "getPublicPaidClaims", "listAllClaims", "markPaid", "getReceiptData", "deleteClaim", "submitDeposit",
  "listDeposits", "deleteDeposit"
]);

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function onRequestPost({ request }) {
  try {
    const input = await request.json();
    const method = String(input?.method || "");
    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse({ ok: false, error: "허용되지 않은 요청입니다." }, 400, request);
    }

    const id = String(input?.id || makeId());
    const body = JSON.stringify({ id, method, args: Array.isArray(input?.args) ? input.args : [] });
    const upstream = await fetch(`${APPS_SCRIPT_URL}?requestId=${encodeURIComponent(id)}&proxy=1`, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: `payload=${body}`
    });
    if (!upstream.ok) throw new Error(`백엔드 응답 오류 (${upstream.status})`);

    const result = await upstream.json();
    if (!result || result.id !== id || typeof result.ok !== "boolean") {
      throw new Error("백엔드 응답을 확인하지 못했습니다.");
    }
    if (method === "submitClaim" && result.ok) {
      const claim = input.args?.[0];
      const saved = await confirmClaimSaved(claim);
      if (!saved) {
        return jsonResponse({
          ok: false,
          error: "서버가 신청 접수를 받았지만 저장된 내역을 확인하지 못했습니다. 신청 내역에서 확인한 뒤, 없으면 다시 등록해 주세요."
        }, 502, request);
      }
    }
    return jsonResponse(result, result.ok ? 200 : 400, request);
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : "서버 요청을 처리하지 못했습니다."
    }, 502, request);
  }
}

async function confirmClaimSaved(claim) {
  if (!claim?.name || !claim?.phone) return false;
  const delays = [350, 700, 1200, 1800];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await new Promise(resolve => setTimeout(resolve, delays[attempt - 1]));
    const id = makeId();
    try {
      const response = await fetch(`${APPS_SCRIPT_URL}?requestId=${encodeURIComponent(id)}&proxy=1`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: `payload=${JSON.stringify({
          id,
          method: "getMyClaims",
          args: [claim.name, claim.phone]
        })}`
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (!data || data.id !== id || data.ok !== true || !Array.isArray(data.result)) continue;
      const found = data.result.some(row =>
        row.category === claim.category &&
        row.detail === claim.detail &&
        Number(row.amount) === Number(claim.amount)
      );
      if (found) return true;
    } catch {}
  }
  return false;
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function corsHeaders(request) {
  return {
    "Access-Control-Allow-Origin": request.headers.get("Origin") || "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
}

function jsonResponse(data, status, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8" }
  });
}


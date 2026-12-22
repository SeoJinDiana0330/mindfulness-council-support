const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwerFCUN3cZAX8haf9yuPu4oTD2953KYNP1WJcgRlppV1bw4NBdR8rg7JYq1nnSESnHGw/exec";
const ALLOWED_METHODS = new Set([
  "getAppConfig", "confirmApplicant", "submitClaim", "getMyClaims",
  "getPublicPaidClaims", "listAllClaims", "markPaid", "getReceiptData", "deleteClaim", "submitDeposit",
  "listDeposits", "deleteDeposit"
]);

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function onRequestPost({ request, env }) {
  try {
    const input = await request.json();
    const method = String(input?.method || "");
    const args = Array.isArray(input?.args) ? input.args : [];
    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse({ ok: false, error: "허용되지 않은 요청입니다." }, 400, request);
    }

    const id = String(input?.id || makeId());

    // Apps Script's own getMyClaims currently returns empty results for valid applicants.
    // Verify the applicant, then return only their rows from the admin list.
    if (method === "getMyClaims") {
      const [name, phone] = args;
      const adminPin = env?.SUPPORT_ADMIN_PIN;
      if (!adminPin) {
        return jsonResponse({ id, ok: false, error: "개인 내역 조회 설정을 확인할 수 없습니다." }, 503, request);
      }
      const identity = await callAppsScript("confirmApplicant", [name, phone]);
      if (!identity.ok || !identity.result?.ok) {
        return jsonResponse({ id, ok: false, error: identity.error || "이름과 휴대폰 뒤 4자리를 확인해 주세요." }, 400, request);
      }
      const all = await callAppsScript("listAllClaims", [adminPin]);
      if (!all.ok || !Array.isArray(all.result)) {
        return jsonResponse({ id, ok: false, error: all.error || "신청 내역을 불러오지 못했습니다." }, 502, request);
      }
      return jsonResponse({
        id,
        ok: true,
        result: all.result.filter(row => String(row.name || "") === String(name))
      }, 200, request);
    }

    const result = await callAppsScript(method, args, id);
    return jsonResponse(result, result.ok ? 200 : 400, request);
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : "서버 요청을 처리하지 못했습니다."
    }, 502, request);
  }
}

async function callAppsScript(method, args, requestedId) {
  const id = requestedId || makeId();
  const body = JSON.stringify({ id, method, args });
  const upstream = await fetch(`${APPS_SCRIPT_URL}?${"requestId"}=${encodeURIComponent(id)}&proxy=1`, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: `payload=${body}`
  });
  if (!upstream.ok) throw new Error(`백엔드 응답 오류 (${upstream.status})`);
  const result = await upstream.json();
  if (!result || result.id !== id || typeof result.ok !== "boolean") {
    throw new Error("백엔드 응답을 확인하지 못했습니다.");
  }
  return result;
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

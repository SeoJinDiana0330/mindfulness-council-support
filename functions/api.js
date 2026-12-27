const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwerFCUN3cZAX8haf9yuPu4oTD2953KYNP1WJcgRlppV1bw4NBdR8rg7JYq1nnSESnHGw/exec";
const ALLOWED_METHODS = new Set([
  "getAppConfig", "confirmApplicant", "submitClaim", "getMyClaims",
  "getPublicPaidClaims", "listAllClaims", "markPaid", "getReceiptData", "deleteClaim", "submitDeposit",
  "listDeposits", "deleteDeposit", "getAdminDashboard", "getPrivateBankAccount", "getPushPublicKey", "savePushSubscription"
]);

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function onRequestPost({ request, env, waitUntil }) {
  try {
    const input = await request.json();
    const method = String(input?.method || "");
    const args = Array.isArray(input?.args) ? input.args : [];
    if (!ALLOWED_METHODS.has(method)) {
      return jsonResponse({ ok: false, error: "허용되지 않은 요청입니다." }, 400, request);
    }

    const id = String(input?.id || makeId());

    if (method === "getPrivateBankAccount" && !isAdminPin(args[0], env)) {
      return jsonResponse({ id, ok: false, error: "관리자 PIN을 확인해 주세요." }, 403, request);
    }

    if (method === "getPushPublicKey") {
      if (!isAdminPin(args[0], env)) return jsonResponse({ id, ok: false, error: "관리자 PIN을 확인해 주세요." }, 403, request);
      if (!env?.PUSH_STORE) return jsonResponse({ id, ok: false, error: "푸시 알림 저장소 설정이 아직 적용되지 않았습니다." }, 503, request);
      const keys = await getVapidKeys(env.PUSH_STORE);
      return jsonResponse({ id, ok: true, result: { publicKey: keys.publicKey } }, 200, request);
    }

    if (method === "savePushSubscription") {
      const [pin, subscription] = args;
      if (!isAdminPin(pin, env)) return jsonResponse({ id, ok: false, error: "관리자 PIN을 확인해 주세요." }, 403, request);
      if (!env?.PUSH_STORE) return jsonResponse({ id, ok: false, error: "푸시 알림 저장소 설정이 아직 적용되지 않았습니다." }, 503, request);
      if (!subscription || typeof subscription.endpoint !== "string" || !subscription.keys?.p256dh || !subscription.keys?.auth) {
        return jsonResponse({ id, ok: false, error: "기기 알림 등록 정보를 확인하지 못했습니다." }, 400, request);
      }
      const key = await subscriptionKey(subscription.endpoint);
      await env.PUSH_STORE.put(`sub:${key}`, JSON.stringify(subscription));
      return jsonResponse({ id, ok: true, result: { saved: true } }, 200, request);
    }

    // Apps Script's own getMyClaims currently returns empty results for valid applicants.
    // Verify the applicant, then return only their rows from the admin list.
    if (method === "getAdminDashboard" && !isAdminPin(args[0], env)) {
      return jsonResponse({ id, ok: false, error: "관리자 PIN을 확인해 주세요." }, 403, request);
    }

    if (method === "confirmApplicant") {
      const result = await cachedApplicant(args[0], env, waitUntil, id);
      return jsonResponse(result, result.ok ? 200 : 400, request);
    }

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
    if (method === "submitClaim" && result.ok) {
      const notification = notifyAdminDevices(env);
      if (typeof waitUntil === "function") waitUntil(notification);
      else await notification;
    }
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

function isAdminPin(value, env) {
  return Boolean(env?.SUPPORT_ADMIN_PIN) && String(value ?? "") === String(env.SUPPORT_ADMIN_PIN);
}

async function getVapidKeys(store) {
  let saved = await store.get("vapid", "json");
  if (saved?.publicKey && saved?.privateJwk) return saved;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicKey = base64Url(concatBytes(Uint8Array.of(4), fromBase64Url(publicJwk.x), fromBase64Url(publicJwk.y)));
  saved = { publicKey, privateJwk };
  await store.put("vapid", JSON.stringify(saved));
  return saved;
}

async function notifyAdminDevices(env) {
  if (!env?.PUSH_STORE) return;
  try {
    const keys = await getVapidKeys(env.PUSH_STORE);
    let cursor;
    do {
      const page = await env.PUSH_STORE.list({ prefix: "sub:", cursor, limit: 100 });
      await Promise.all(page.keys.map(async item => {
        const subscription = await env.PUSH_STORE.get(item.name, "json");
        if (!subscription?.endpoint) return;
        try {
          const token = await vapidToken(keys, new URL(subscription.endpoint).origin);
          const response = await fetch(subscription.endpoint, {
            method: "POST",
            headers: { Authorization: `vapid t=${token}, k=${keys.publicKey}`, TTL: "60" }
          });
          if (response.status === 404 || response.status === 410) await env.PUSH_STORE.delete(item.name);
          else if (!response.ok) console.error("Push delivery failed", response.status);
        } catch (error) {
          console.error("Push delivery failed", error);
        }
      }));
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  } catch (error) {
    console.error("Push notification unavailable", error);
  }
}

async function vapidToken(keys, audience) {
  const header = base64Url(new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: "https://mindfulness-council-support.pages.dev/"
  })));
  const unsigned = `${header}.${payload}`;
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

async function subscriptionKey(endpoint) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function fromBase64Url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function concatBytes(...arrays) {
  const result = new Uint8Array(arrays.reduce((size, array) => size + array.length, 0));
  let offset = 0;
  for (const array of arrays) { result.set(array, offset); offset += array.length; }
  return result;
}

async function cachedApplicant(suffix, env, waitUntil, id) {
  const value = String(suffix ?? "").trim();
  if (!/^\d{4}$/.test(value) || !env?.PUSH_STORE || !env?.SUPPORT_ADMIN_PIN) {
    return callAppsScript("confirmApplicant", [value], id);
  }
  let key;
  try {
    const secret = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(env.SUPPORT_ADMIN_PIN)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", secret, new TextEncoder().encode("applicant-v1:" + value));
    key = "identity:v1:" + [...new Uint8Array(signature)].map(x => x.toString(16).padStart(2, "0")).join("");
    const cached = await env.PUSH_STORE.get(key, "json");
    if (cached?.ok && cached?.name) return { id, ok: true, result: cached };
  } catch { key = undefined; }
  const response = await callAppsScript("confirmApplicant", [value], id);
  if (key && response.ok && response.result?.ok && response.result?.name) {
    const save = env.PUSH_STORE.put(key, JSON.stringify(response.result), { expirationTtl: 60 }).catch(() => {});
    if (typeof waitUntil === "function") waitUntil(save);
    else await save;
  }
  return response;
}

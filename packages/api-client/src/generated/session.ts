// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const restoreStatus = (input: {id: operations["restoreStatus"]["parameters"]["path"]["id"]; setupToken?:string}, signal?: AbortSignal) => request<operations["restoreStatus"]["responses"][200]["content"]["application/json"]>("GET", "/api/admin/restores/"+encodeURIComponent(String(input.id)), undefined, signal,{...(input.setupToken?{"X-Setup-Token":input.setupToken}:{})});
export const eventsUrl = () => "/api/events";
export const health = (signal?: AbortSignal) => request<operations["health"]["responses"][200]["content"]["application/json"]>("GET", "/api/health", undefined, signal);
export const logout = (signal?: AbortSignal) => request<operations["logout"]["responses"][200]["content"]["application/json"]>("DELETE", "/api/sessions/current", undefined, signal);
export const renewSession = (input: {body: operations["renewSession"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["renewSession"]["responses"][200]["content"]["application/json"]>("POST", "/api/sessions/current/renew", input.body, signal);
export const getStatus = (signal?: AbortSignal) => request<operations["getStatus"]["responses"][200]["content"]["application/json"]>("GET", "/api/status", undefined, signal);
export const lock = (signal?: AbortSignal) => request<operations["lock"]["responses"][200]["content"]["application/json"]>("POST", "/api/vault/lock", undefined, signal);

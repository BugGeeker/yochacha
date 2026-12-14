// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const cdnSettings = (signal?: AbortSignal) => request<operations["cdnSettings"]["responses"][200]["content"]["application/json"]>("GET", "/api/admin/cdn", undefined, signal);
export const saveCdn = (input: {body: operations["saveCdn"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["saveCdn"]["responses"][200]["content"]["application/json"]>("POST", "/api/admin/cdn", input.body, signal);
export const probeCdn = (signal?: AbortSignal) => request<operations["probeCdn"]["responses"][200]["content"]["application/json"]>("POST", "/api/admin/cdn/probe", undefined, signal);
export const updateSettings = (input: {body: operations["updateSettings"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["updateSettings"]["responses"][200]["content"]["application/json"]>("PATCH", "/api/admin/settings", input.body, signal);
export const listUsers = (signal?: AbortSignal) => request<operations["listUsers"]["responses"][200]["content"]["application/json"]>("GET", "/api/admin/users", undefined, signal);
export const createUser = (input: {body: operations["createUser"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["createUser"]["responses"][200]["content"]["application/json"]>("POST", "/api/admin/users", input.body, signal);

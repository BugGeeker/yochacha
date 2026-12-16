// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const createCreator = (input: {body: operations["createCreator"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["createCreator"]["responses"][200]["content"]["application/json"]>("POST", "/api/creators", input.body, signal);
export const deleteCreator = (input: {id: operations["deleteCreator"]["parameters"]["path"]["id"]; query?: operations["deleteCreator"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["deleteCreator"]["responses"][200]["content"]["application/json"]>("DELETE", url("/api/creators/"+encodeURIComponent(String(input.id)),input.query), undefined, signal);
export const renameCreator = (input: {id: operations["renameCreator"]["parameters"]["path"]["id"]; body: operations["renameCreator"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["renameCreator"]["responses"][200]["content"]["application/json"]>("PATCH", "/api/creators/"+encodeURIComponent(String(input.id)), input.body, signal);

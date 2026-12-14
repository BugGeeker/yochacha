// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const getCollection = (input: {id: operations["getCollection"]["parameters"]["path"]["id"]; query?: operations["getCollection"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["getCollection"]["responses"][200]["content"]["application/json"]>("GET", url("/api/collections/"+encodeURIComponent(String(input.id)),input.query), undefined, signal);
export const listCreators = (signal?: AbortSignal) => request<operations["listCreators"]["responses"][200]["content"]["application/json"]>("GET", "/api/creators", undefined, signal);
export const saveFilter = (input: {body: operations["saveFilter"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["saveFilter"]["responses"][200]["content"]["application/json"]>("POST", "/api/filters", input.body, signal);
export const getFilter = (input: {key: operations["getFilter"]["parameters"]["path"]["key"]}, signal?: AbortSignal) => request<operations["getFilter"]["responses"][200]["content"]["application/json"]>("GET", "/api/filters/"+encodeURIComponent(String(input.key)), undefined, signal);
export const getGallery = (input: {query?: operations["getGallery"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["getGallery"]["responses"][200]["content"]["application/json"]>("GET", url("/api/gallery",input.query), undefined, signal);
export const getShared = (input: {query?: operations["getShared"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["getShared"]["responses"][200]["content"]["application/json"]>("GET", url("/api/shared",input.query), undefined, signal);

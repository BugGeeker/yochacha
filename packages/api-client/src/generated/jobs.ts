// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const authorizeBatch = (input: {batch: operations["authorizeBatch"]["parameters"]["path"]["batch"]}, signal?: AbortSignal) => request<operations["authorizeBatch"]["responses"][200]["content"]["application/json"]>("POST", "/api/job-batches/"+encodeURIComponent(String(input.batch))+"/reauthorize", undefined, signal);
export const listJobs = (signal?: AbortSignal) => request<operations["listJobs"]["responses"][200]["content"]["application/json"]>("GET", "/api/jobs", undefined, signal);
export const retryCovers = (signal?: AbortSignal) => request<operations["retryCovers"]["responses"][200]["content"]["application/json"]>("POST", "/api/jobs/covers/retry", undefined, signal);
export const pauseJob = (input: {asset: operations["pauseJob"]["parameters"]["path"]["asset"]}, signal?: AbortSignal) => request<operations["pauseJob"]["responses"][200]["content"]["application/json"]>("POST", "/api/jobs/"+encodeURIComponent(String(input.asset))+"/pause", undefined, signal);
export const retryJob = (input: {asset: operations["retryJob"]["parameters"]["path"]["asset"]}, signal?: AbortSignal) => request<operations["retryJob"]["responses"][200]["content"]["application/json"]>("POST", "/api/jobs/"+encodeURIComponent(String(input.asset))+"/retry", undefined, signal);

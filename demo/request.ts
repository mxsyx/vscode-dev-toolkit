import { useRequest } from "ahooks";
import type { Options as UseRequestOptions } from "ahooks/lib/useRequest/src/types";
import { toast } from "sonner";

import type { Endpoints } from "./contracts";
import ROUTES from "@/routes";

import { IS_CLIENT } from "./constants";
import { traceHttpEvent, type HttpEvent } from "./track";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export type ServiceOptions<
  TData,
  TParams extends any[] = [],
> = UseRequestOptions<TData, TParams>;

export class HttpError extends Error {
  statusCode: number;
  code: number;
  errorCode?: string;

  constructor(
    statusCode: number,
    code: number,
    message: string,
    errorCode?: string,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.errorCode = errorCode;
  }
}

/**
 * Sends an HTTP request to the specified URL with the provided options.
 *
 * @param url - The URL to send the request to.
 * @param options - Optional configuration for the request.
 * @param options.method - The HTTP method to use. Defaults to 'GET'.
 * @param options.payload - The payload to send in the request body for non-GET/DELETE requests.
 * @throws Will throw an error if the response status is not OK.
 */
export async function request<T = any>(
  url: URL,
  options: {
    method?: HttpMethod;
    payload?: any;
    showError?: boolean;
    errorEvent?: HttpEvent;
    successEvent?: HttpEvent;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const showError = options.showError ?? true;

  // Construct the headers
  const headers = new Headers();
  headers.append("Req-Source", "4");

  // 管理员编辑器
  if (IS_CLIENT && window.parent !== window) {
    const accessTokenName = localStorage.getItem("accessTokenName");
    if (accessTokenName) {
      headers.append(
        accessTokenName,
        localStorage.getItem(accessTokenName) || "",
      );
    }
  }

  const fingerprint = IS_CLIENT ? localStorage.getItem("fingerprint") : null;
  if (fingerprint) {
    headers.append("X-Fingerprint", fingerprint);
  }

  if (method !== "GET") {
    headers.append("Content-Type", "application/json");
    if (!options.payload) {
      options.payload = {};
    }
  }

  try {
    const response = await fetch(url, {
      method: method,
      headers: headers,
      body: JSON.stringify(options.payload),
      mode: "cors",
      cache: "no-cache",
      credentials: "include",
    });

    if (!response.headers.get("Content-Type")?.includes("application/json")) {
      if (!response.ok) {
        throw new HttpError(
          response.status,
          response.status,
          response.statusText,
        );
      }
      return (await response.blob()) as T;
    }

    const result = await response.json();

    if (!response.ok || result.code !== 200) {
      throw new HttpError(
        response.status,
        result.code,
        result.message,
        result.errorCode,
      );
    }
    if (options.successEvent) {
      traceHttpEvent(options.successEvent);
    }

    return result.data;
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.statusCode === 502) {
        if (IS_CLIENT && !location.pathname.endsWith(ROUTES.UPGRADE.path)) {
          sessionStorage.setItem("upgradeBackTo", location.href);
          location.href = ROUTES.UPGRADE.path;
        }
      } else if (error.code === 401) {
      } else if (error.code === 500) {
        if (error.message !== "Internal Server Error") {
          toast.error(error.message);
        } else {
          toast.error("遇到了点问题，请稍后重试 ~");
        }
      } else if (showError) {
        toast.error(error.message);
      }
    }
    if (options.errorEvent) {
      traceHttpEvent(options.errorEvent);
    }
    console.error(`${method} ${url.href}`);
    throw error;
  }
}

/**
 * Returns a URL constructed from the given endpoint and params.
 *
 * @param path - The path to construct the URL from.
 * @param params - The search parameters and path parameters to include in the constructed URL.
 */
export function buildUrl(path: string, params: Dict = {}) {
  // URL path parameters
  const names = path.match(/:\w+/g);
  if (names !== null) {
    for (let name of names) {
      name = name.slice(1);
      path = path.replace(`:${name}`, params[name]);
      delete params[name];
    }
  }

  const url = new URL(
    `/api/${path}`,
    IS_CLIENT ? location.origin : process.env.API_URL,
  );

  // URL search parameters
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v !== undefined) url.searchParams.append(key, String(v));
      }
    } else {
      url.searchParams.append(key, String(value));
    }
  }

  return url;
}

/**
 * Returns a hook to make requests to the specified endpoint provided in the
 * argument with optional parameters. The generic types T and K represent the
 * endpoint and http method respectively.
 *
 * @param endpoint - The API endpoint to make the request to.
 * @param options
 * @param options.method - The HTTP method to use to make the request.
 * @param options.payload - An optional payload to send in the request.
 * @param options.params - An optional object containing
 * the search parameters and path parameters to be sent in the request.
 * @param options.refreshDeps - An array of dependencies to refresh the request.
 * @param options.manual - Whether to make the request manually. Defaults to true.
 * @param options.ready - Whether to make the request immediately.
 */
export function useEndpoint<
  T extends keyof Endpoints,
  K extends keyof Endpoints[T],
>(
  endpoint: T,
  // @ts-ignore
  options: UseRequestOptions<Endpoints[T][K]["data"], any> & {
    method: K;
    // @ts-ignore
    payload?: Endpoints[T][K]["payload"];
    // @ts-ignore
    params?: Endpoints[T][K]["params"];
    errorEvent?: HttpEvent;
    successEvent?: HttpEvent;
  } = {},
) {
  // @ts-ignore
  type TData = Endpoints[T][K]["data"];
  // @ts-ignore
  type TPayload = Endpoints[T][K]["payload"];
  // @ts-ignore
  type TParams = Endpoints[T][K]["params"];

  const {
    method,
    payload: defaultPayload,
    params: defaultParams,
    manual = true,
    refreshDeps = [],
    onError,
    errorEvent,
    successEvent,
    ...rest
  } = options;

  return useRequest<TData, [TPayload?, TParams?]>(
    function (payload = defaultPayload, params = defaultParams) {
      return request(buildUrl(endpoint, params as Dict), {
        method: method as HttpMethod,
        payload: payload,
        showError: !onError,
        errorEvent,
        successEvent,
      });
    },
    {
      retryCount: 0,
      refreshDeps: [
        ...Object.values(defaultPayload ?? {}),
        ...Object.values(defaultParams ?? {}),
        ...refreshDeps,
      ],
      manual,
      onError,
      ...rest,
    },
  );
}

export function fetchEndpoint<
  T extends keyof Endpoints,
  K extends keyof Endpoints[T],
>(
  endpoint: T,
  // @ts-ignore
  options: {
    method: K;
    // @ts-ignore
    payload?: Endpoints[T][K]["payload"];
    // @ts-ignore
    params?: Endpoints[T][K]["params"];
    showError?: boolean;
    errorEvent?: HttpEvent;
    successEvent?: HttpEvent;
  } = {},
) {
  // @ts-ignore
  type TData = Endpoints[T][K]["data"];

  return request<TData>(buildUrl(endpoint, options.params as Dict), {
    method: options.method as HttpMethod,
    payload: options.payload,
    showError: options.showError ?? true,
    errorEvent: options.errorEvent,
    successEvent: options.successEvent,
  });
}

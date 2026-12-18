const API_PREFIX = "/api";

export class ApiError extends Error {
  constructor(message, code = "API_ERROR") {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

export async function api(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      method: options.method || "GET",
      credentials: "same-origin",
      headers: options.body ? { "Content-Type": "application/json" } : {},
      body: options.body
    });
  } catch {
    throw new ApiError("Could not reach the server. Check your connection and retry.", "NETWORK_ERROR");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new ApiError("The server returned an unreadable response.");
  }
  if (!response.ok) {
    throw new ApiError(result.error || "The request could not be completed. Please retry.", response.status === 401 ? "AUTH_REQUIRED" : "API_ERROR");
  }
  return result;
}

export function friendlyErrorMessage(error) {
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}

export function dashboardPath(role) {
  const pages = {
    citizen: "/pages/citizens/dashboard.html?v=holiday-ui-6",
    official: "/pages/officials/dashboard.html?v=holiday-ui-6",
    collector: "/pages/collectors/dashboard.html?v=holiday-ui-6"
  };
  return pages[role] || "/login.html";
}
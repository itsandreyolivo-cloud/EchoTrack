import { api, dashboardPath, friendlyErrorMessage } from "../services/local-api.js?v=sqlite-1";

const form = document.querySelector("#loginForm");
const alertBox = document.querySelector("#alert");
const emailInput = form.elements.email;
const passwordInput = form.elements.password;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Display operation feedback without interpreting it as HTML.
function showMessage(message, type = "error") {
  alertBox.textContent = message;
  alertBox.className = message ? `alert alert-${type}` : "";
}

// Validate login fields before checking the local demo accounts.
function validateCredentials(email, password) {
  if (!email) return "Enter your email address.";
  if (email.length > 254) return "Email addresses can be no longer than 254 characters.";
  if (!emailPattern.test(email)) return "Enter a valid email address.";
  if (!password) return "Enter your password.";
  if (password.length > 64) return "Passwords can be no longer than 64 characters.";
  return "";
}

for (const input of [emailInput, passwordInput]) {
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    showMessage("");
  });
}

// Sign in locally and route to the dashboard for the selected role.
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button[type=submit]");
  if (button.disabled) return;
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const validationMessage = validateCredentials(email, password);
  if (validationMessage) {
    const invalidInput = !email || email.length > 254 || !emailPattern.test(email) ? emailInput : passwordInput;
    invalidInput.setAttribute("aria-invalid", "true");
    showMessage(validationMessage);
    invalidInput.focus();
    return;
  }

  emailInput.value = email;
  button.disabled = true;
  button.textContent = "Signing in...";
  showMessage("");

  try {
    const result = await api("/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });
    location.assign(dashboardPath(result.user.role));
  } catch (error) {
    showMessage(friendlyErrorMessage(error));
    button.disabled = false;
    button.textContent = "Sign in";
  }
});


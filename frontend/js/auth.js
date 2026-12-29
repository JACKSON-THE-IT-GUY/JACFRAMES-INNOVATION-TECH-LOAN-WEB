(() => {
  const $ = (id) => document.getElementById(id);
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const home = new URL(local ? "connected.html" : "./", location.href).href;
  const recovery = new URL("auth.html", location.href).href;
  $("homeLink").href = home;
  $("guestLink").href = home;
  if (!window.supabase) {
    $("authMessage").hidden = false;
    $("authMessage").textContent = "Sign-in could not load. Check your connection and reload.";
    $("authSubmit").disabled = true;
    $("googleLogin").disabled = true;
    return;
  }
  const client = window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabasePublishableKey);
  let mode = "login";
  function message(value) {
    $("authMessage").textContent = value;
    $("authMessage").hidden = !value;
  }
  function setMode(next) {
    mode = next;
    message("");
    const reset = mode === "reset";
    const update = mode === "update";
    $("authTitle").textContent = reset ? "Reset your password" : update ? "Choose a new password" : mode === "signup" ? "Create your account" : "Welcome back";
    $("authDescription").textContent = reset ? "We’ll email you a secure recovery link." : update ? "Enter your new password below." : "Sign in to apply and see your applications and repayments.";
    $("authMethods").hidden = reset || update;
    $("emailLabel").hidden = update;
    $("email").required = !update;
    $("passwordLabel").hidden = reset;
    $("password").required = !reset;
    $("password").autocomplete = mode === "login" ? "current-password" : "new-password";
    $("authSubmit").textContent = reset ? "Send recovery link" : update ? "Update password" : mode === "signup" ? "Create account" : "Sign in";
    $("switchMode").textContent = mode === "login" ? "Create an account" : "Back to sign in";
    $("authLinks").hidden = update;
    $("forgotPassword").hidden = reset;
  }
  function busy(value) {
    $("authSubmit").disabled = value;
    $("googleLogin").disabled = value;
    $("switchMode").disabled = value;
    $("forgotPassword").disabled = value;
  }
  $("switchMode").addEventListener("click", () => setMode(mode === "login" ? "signup" : "login"));
  $("forgotPassword").addEventListener("click", () => setMode("reset"));
  $("googleLogin").addEventListener("click", async () => {
    busy(true);
    try {
      const { error } = await client.auth.signInWithOAuth({ provider: "google", options: { redirectTo: home } });
      if (error) throw error;
    } catch (error) {
      message(error.message || "Google sign-in failed. Please try again.");
      busy(false);
    }
  });
  $("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    busy(true);
    message("");
    try {
      const email = $("email").value.trim();
      const password = $("password").value;
      let result;
      if (mode === "reset") result = await client.auth.resetPasswordForEmail(email, { redirectTo: recovery });
      else if (mode === "update") result = await client.auth.updateUser({ password });
      else if (mode === "signup") result = await client.auth.signUp({ email, password });
      else result = await client.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
      if (mode === "reset") message("If this address is registered, check your inbox for a recovery link.");
      else if (mode === "signup" && !result.data.session) message("Your account was created, but email confirmation is still enabled in the authentication service. Contact the administrator.");
      else location.assign(home);
    } catch (error) {
      message(error.message || "Sign-in failed. Please try again.");
    } finally {
      busy(false);
    }
  });
  client.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") setMode("update");
  });
})();

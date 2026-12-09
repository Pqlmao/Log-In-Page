import { useEffect, useRef, useState } from "react";
import LoginPage from "./LoginPage";
import HomePage from "./HomePage";
import DetailPage from "./DetailPage";
import RankingPage from "./RankingPage";
import ProfilePage from "./ProfilePage";
import { exchangeOAuth, login, logout } from "./api";

const isDemoLogin = import.meta.env.VITE_DEMO_LOGIN === "true";
const DEMO_EMAIL = "test@gmail.com";
const DEMO_PASSWORD = "1234";
const SESSION_KEY = "myplaylist-session";
function App() {
  const [oauthReturn] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const provider = params.get("provider");
    const result = params.get("oauth");
    if (isDemoLogin || !result || !["google", "discord"].includes(provider)) return null;
    return { provider, result, label: provider === "google" ? "Google" : "Discord" };
  });
  const [session, setSession] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(SESSION_KEY)) || null;
    } catch {
      return null;
    }
  });
  const [currentPage, setCurrentPage] = useState(() =>
    sessionStorage.getItem(SESSION_KEY) ? "home" : "login",
  );
  const [loginError, setLoginError] = useState(() => {
    if (!oauthReturn || oauthReturn.result === "complete") return "";
    const { result, label } = oauthReturn;
    if (result === "account_conflict") {
      return `Akun ${label} ini belum bisa digunakan. Jika email sudah terdaftar, gunakan metode masuk sebelumnya.`;
    }
    if (result === "unavailable") return `Login ${label} belum dikonfigurasi.`;
    return `Login ${label} gagal atau dibatalkan. Coba lagi.`;
  });
  const [isLoading, setIsLoading] = useState(oauthReturn?.result === "complete");
  const handledOAuthReturn = useRef(false);

  useEffect(() => {
    if (!oauthReturn || handledOAuthReturn.current) return;
    const url = new URL(window.location.href);
    handledOAuthReturn.current = true;
    url.searchParams.delete("oauth");
    url.searchParams.delete("provider");
    window.history.replaceState(null, "", url);

    if (oauthReturn.result !== "complete") return;
    exchangeOAuth(oauthReturn.provider)
      .then(({ token, user }) => {
        storeSession({ token, user });
        setCurrentPage("home");
      })
      .catch(() => setLoginError(`Login ${oauthReturn.label} gagal. Coba lagi.`))
      .finally(() => setIsLoading(false));
  }, [oauthReturn]);

  function handleOAuthLogin(provider) {
    const url = new URL(`/api/auth/${provider}/start`, window.location.origin);
    if (import.meta.env.DEV && url.hostname === "127.0.0.1") url.hostname = "localhost";
    window.location.assign(url);
  }

  function storeSession(nextSession) {
    setSession(nextSession);
    if (nextSession)
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession));
    else sessionStorage.removeItem(SESSION_KEY);
  }

  async function handleLogin(credentials) {
    setLoginError("");

    if (isDemoLogin) {
      if (
        credentials.email.trim().toLowerCase() !== DEMO_EMAIL ||
        credentials.password !== DEMO_PASSWORD
      ) {
        setLoginError("Email atau kata sandi simulasi salah.");
        return;
      }

      storeSession({
        demo: true,
        user: { display_name: "Larp", username: "Imustlarp" },
      });
      setCurrentPage("home");
      return;
    }

    setIsLoading(true);

    try {
      const authenticatedSession = await login(credentials);
      storeSession(authenticatedSession);
      setCurrentPage("home");
    } catch (error) {
      setLoginError(
        error instanceof TypeError
          ? "Tidak dapat terhubung ke server. Pastikan backend sedang berjalan."
          : error.message,
      );
    } finally {
      setIsLoading(false);
    }
  }

  async function handleLogout() {
    if (session?.token) {
      try {
        await logout(session.token);
      } catch (error) {
        setLoginError(error.message);
        setCurrentPage("login");
        return;
      }
    }
    storeSession(null);
    setCurrentPage("login");
  }

  return (
    <>
      {(!session || currentPage === "login") && (
        <LoginPage
          onLogin={handleLogin}
          error={loginError}
          isLoading={isLoading}
          canRegister={!isDemoLogin}
          onOAuthLogin={isDemoLogin ? undefined : handleOAuthLogin}
        />
      )}

      {session && currentPage === "home" && (
        <HomePage
          onSelectDetail={() => setCurrentPage("detail")}
          onNavigate={setCurrentPage}
          token={session.token}
          demo={session.demo}
          onLogout={handleLogout}
        />
      )}
      {session && currentPage === "ranking" && (
        <RankingPage
          onNavigate={setCurrentPage}
          token={session.token}
          demo={session.demo}
          onLogout={handleLogout}
        />
      )}
      {session && currentPage === "profile" && (
        <ProfilePage
          onNavigate={setCurrentPage}
          token={session.token}
          demo={session.demo}
          onLogout={handleLogout}
        />
      )}
      {session && currentPage === "detail" && (
        <DetailPage
          onBack={() => setCurrentPage("home")}
          onNavigate={setCurrentPage}
          token={session.token}
          demo={session.demo}
          onLogout={handleLogout}
        />
      )}
    </>
  );
}

export default App;

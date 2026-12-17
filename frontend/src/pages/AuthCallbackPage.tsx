import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { setToken, storeUser, type User } from "../api";

export default function AuthCallbackPage() {
  const navigate = useNavigate();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");
    const userRaw = params.get("user");

    if (token && userRaw) {
      try {
        const user = JSON.parse(decodeURIComponent(userRaw)) as User;
        setToken(token);
        storeUser(user);
        navigate("/", { replace: true });
      } catch {
        navigate("/login?error=invalid_callback", { replace: true });
      }
    } else {
      navigate("/login?error=missing_token", { replace: true });
    }
  }, [navigate]);

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center">
      <p className="text-sm text-gray-500">Signing you in…</p>
    </div>
  );
}

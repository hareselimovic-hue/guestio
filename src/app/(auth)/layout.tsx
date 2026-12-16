import { Suspense } from "react";
import { AuthQuote, AuthQuoteEn, AuthTagline, AuthTaglineEn } from "./AuthCopy";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex">
      {/* Left — form */}
      <div className="w-full lg:w-1/2 flex flex-col bg-canvas-3 lg:bg-white">
        <div className="px-8 pt-10 flex flex-col items-center lg:items-start">
          <div className="inline-block bg-navy text-white px-4 py-2 rounded-lg font-bold text-xl tracking-tight">
            SmartStay
          </div>
          <p className="text-ink-2 text-xs mt-1.5 lg:hidden">
            <Suspense fallback={<AuthTaglineEn />}>
              <AuthTagline />
            </Suspense>
          </p>
        </div>
        <div className="flex-1 flex items-start lg:items-center justify-center px-6 pt-6 pb-10 lg:py-10">
          <div className="w-full max-w-sm bg-white lg:bg-transparent rounded-2xl shadow-sm lg:shadow-none p-7 lg:p-0">
            {children}
          </div>
        </div>
      </div>

      {/* Right — image */}
      <div
        className="hidden lg:flex lg:w-1/2 relative flex-col items-center justify-end pb-16"
        style={{
          backgroundImage:
            "url('/auth-bg.jpg')",
          backgroundSize: "cover",
          backgroundPosition: "center",
        }}
      >
        {/* Dark overlay */}
        <div className="absolute inset-0 bg-black/50" />

        {/* Quote */}
        <div className="relative z-10 text-center px-12">
          <p className="text-white text-2xl font-semibold leading-snug mb-3">
            <Suspense fallback={<AuthQuoteEn />}>
              <AuthQuote />
            </Suspense>
          </p>
          <p className="text-white/60 text-sm tracking-widest uppercase">SmartStay</p>
        </div>
      </div>
    </div>
  );
}

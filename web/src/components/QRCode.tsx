import { useEffect, useState } from "react";
import QRCodeLib from "qrcode";

interface QRCodeProps {
  value: string;
  size?: number;
  className?: string;
}

// Renders a crisp QR code on a permanent white card so phone cameras can scan
// it reliably in both Day and Night themes.
export function QRCode({ value, size = 160, className = "" }: QRCodeProps) {
  const [src, setSrc] = useState<string>("");

  useEffect(() => {
    let alive = true;
    if (!value) {
      setSrc("");
      return;
    }
    QRCodeLib.toDataURL(value, {
      width: size * 2,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        if (alive) setSrc("");
      });
    return () => {
      alive = false;
    };
  }, [value, size]);

  if (!src) {
    return (
      <div
        className={`grid place-items-center rounded-xl bg-pure p-2 text-xs text-slate-500 ${className}`}
        style={{ width: size + 16, height: size + 16 }}
      >
        QR
      </div>
    );
  }

  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center rounded-xl bg-pure p-2 shadow-xs ring-1 ring-black/10 ${className}`}
    >
      <img
        src={src}
        alt={`QR: ${value}`}
        width={size}
        height={size}
        className="block rounded-md"
        style={{ width: size, height: size }}
      />
    </div>
  );
}

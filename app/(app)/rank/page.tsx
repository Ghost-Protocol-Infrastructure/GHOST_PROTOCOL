import { permanentRedirect } from "next/navigation";

export default function LegacyRankRedirectPage() {
  permanentRedirect("/radar");
}

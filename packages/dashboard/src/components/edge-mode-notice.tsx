import { Banner } from "@nocoo/basalt/components/banner";
import { Link } from "@nocoo/basalt/components/link";

export function EdgeModeNotice({ feature }: { feature: string }) {
  return (
    <Banner
      tone="info"
      title="Edge-only mode active"
      description={
        <>
          {feature} is disabled when Raven runs in <code>--mode edge</code>. Manage remote origins,
          model groups, and compression in{" "}
          <Link href="/edge" className="underline">
            Edge Router
          </Link>
          , or restart Raven in <code>hybrid</code> or <code>proxy</code> mode to enable local
          Copilot.
        </>
      }
    />
  );
}

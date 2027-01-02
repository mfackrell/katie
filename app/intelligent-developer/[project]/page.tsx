import { IntelligentDeveloperProject } from "@/components/intelligent-developer";

export default async function Page({ params }: { params: Promise<{ project: string }> }) {
  return <IntelligentDeveloperProject key={(await params).project} id={(await params).project} />;
}

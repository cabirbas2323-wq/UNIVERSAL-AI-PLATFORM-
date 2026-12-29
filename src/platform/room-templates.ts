/**
 * Versioned, immutable room templates. Templates describe recommended work
 * areas and capability hints; they never launch agents or grant tool access.
 */

export interface RoomTemplateRoom {
  readonly key: string;
  readonly name: string;
  readonly purpose: string;
  readonly recommendedAgentRole: string;
  readonly capabilityHints: readonly string[];
}

export interface RoomTemplate {
  readonly templateId: string;
  readonly version: number;
  readonly name: string;
  readonly description: string;
  readonly requiredResources: readonly string[];
  readonly rooms: readonly RoomTemplateRoom[];
}

const TEMPLATES: readonly RoomTemplate[] = [
  {
    templateId: "software-development",
    version: 1,
    name: "Software Development",
    description:
      "A separated workflow for implementation, test/review, and bug fixing. Your connected AI decides which agents to start and how to coordinate them.",
    requiredResources: ["repository"],
    rooms: [
      {
        key: "development",
        name: "Development",
        purpose: "Implement approved changes and keep work scoped to the assigned repository.",
        recommendedAgentRole: "implementer",
        capabilityHints: ["repository.read", "repository.write", "test.run"],
      },
      {
        key: "test-review",
        name: "Test and Review",
        purpose: "Run checks, inspect diffs, and review changes independently.",
        recommendedAgentRole: "reviewer",
        capabilityHints: ["repository.read", "test.run", "diff.review"],
      },
      {
        key: "bug-fix",
        name: "Bug Fix",
        purpose: "Reproduce reported defects, isolate causes, and prepare focused fixes.",
        recommendedAgentRole: "debugger",
        capabilityHints: ["repository.read", "repository.write", "issue.read", "test.run"],
      },
    ],
  },
  {
    templateId: "troubleshooting",
    version: 1,
    name: "Troubleshooting",
    description: "Separate diagnosis, remediation planning and validation; no changes are made by the template.",
    requiredResources: ["problem-report", "diagnostic-evidence"],
    rooms: [
      { key: "diagnosis", name: "Diagnosis", purpose: "Inspect approved evidence and reproduce the issue.", recommendedAgentRole: "diagnostician", capabilityHints: ["diagnostics.read", "issue.read", "logs.read"] },
      { key: "remediation", name: "Remediation", purpose: "Propose focused corrections and validate only approved changes.", recommendedAgentRole: "debugger", capabilityHints: ["diagnostics.read", "test.run", "diff.review"] },
    ],
  },
  {
    templateId: "research",
    version: 1,
    name: "Research",
    description: "Separate collection, source verification and synthesis.",
    requiredResources: ["research-question"],
    rooms: [
      { key: "research", name: "Source Research", purpose: "Collect relevant sources within approved access limits.", recommendedAgentRole: "researcher", capabilityHints: ["web.search", "document.read"] },
      { key: "synthesis", name: "Evidence Review", purpose: "Check sources and synthesize evidence without inventing certainty.", recommendedAgentRole: "reviewer", capabilityHints: ["document.read", "citation.verify"] },
    ],
  },
  {
    templateId: "video-editing",
    version: 1,
    name: "Video Editing",
    description: "Prepare original or authorized media, edit a separate copy and review exports.",
    requiredResources: ["media-files", "editing-brief"],
    rooms: [
      { key: "assets", name: "Media Assets", purpose: "Inspect and organize approved media assets.", recommendedAgentRole: "asset-reviewer", capabilityHints: ["media.read", "media.inspect"] },
      { key: "editing", name: "Video Editing", purpose: "Prepare edits and preview exports only within granted permissions.", recommendedAgentRole: "editor", capabilityHints: ["video.edit", "video.render", "audio.edit"] },
      { key: "review", name: "Export Review", purpose: "Verify timing, framing and export quality.", recommendedAgentRole: "reviewer", capabilityHints: ["media.inspect", "video.preview"] },
    ],
  },
  {
    templateId: "design",
    version: 1,
    name: "Design",
    description: "Explore concepts, create approved designs and review accessibility and quality.",
    requiredResources: ["design-brief"],
    rooms: [
      { key: "design", name: "Design Studio", purpose: "Create concepts and designs based on the brief.", recommendedAgentRole: "designer", capabilityHints: ["design.create", "image.edit"] },
      { key: "review", name: "Design Review", purpose: "Evaluate design and accessibility evidence.", recommendedAgentRole: "reviewer", capabilityHints: ["design.inspect", "accessibility.review"] },
    ],
  },
  {
    templateId: "testing",
    version: 1,
    name: "Testing",
    description: "Prepare checks, execute approved tests and record results independently.",
    requiredResources: ["test-target", "acceptance-criteria"],
    rooms: [
      { key: "test-planning", name: "Test Planning", purpose: "Define independent acceptance checks and fixtures.", recommendedAgentRole: "test-planner", capabilityHints: ["test.plan", "repository.read"] },
      { key: "execution", name: "Test Execution", purpose: "Execute only explicitly granted test operations.", recommendedAgentRole: "tester", capabilityHints: ["test.run", "test.report"] },
    ],
  },
  {
    templateId: "administration",
    version: 1,
    name: "Administration",
    description: "Plan tasks and review status without sharing private accounts or automatically sending messages.",
    requiredResources: ["work-brief"],
    rooms: [
      { key: "planning", name: "Planning", purpose: "Organize assigned work; the connected AI retains coordination.", recommendedAgentRole: "coordinator", capabilityHints: ["task.read", "task.plan"] },
      { key: "review", name: "Status Review", purpose: "Review permitted status and prepare reports.", recommendedAgentRole: "reporter", capabilityHints: ["task.read", "report.prepare"] },
    ],
  },
  {
    templateId: "game-development",
    version: 1,
    name: "Oyun Geliştirme",
    description: "Oyun mekaniği, tasarım, test ve hata düzeltme için dört alt oda. Yalnızca oda ve rol önerileri oluşturulur.",
    requiredResources: [],
    rooms: [
      {
        key: "gameplay", name: "Yazılım Odası", recommendedAgentRole: "gameplay-developer",
        purpose: "Oyun döngüsünü ve hareket kurallarını tanımla. Onaylanmış değişiklikler için kabul ölçütleri yaz.",
        capabilityHints: ["gameplay.design", "gameplay.implement"],
      },
      {
        key: "game-design", name: "Tasarım Odası", recommendedAgentRole: "game-designer",
        purpose: "Özgün bölüm yapısını, kontrolleri ve erişilebilir arayüz akışını tasarla.",
        capabilityHints: ["level.design", "gameplay.balance"],
      },
      {
        key: "playtest", name: "Test Odası", recommendedAgentRole: "playtester",
        purpose: "Tekrarlanabilir oynanış senaryoları hazırla. Beklenen ve gözlenen sonuçları ayrı kaydet.",
        capabilityHints: ["gameplay.test", "gameplay.inspect"],
      },
      {
        key: "game-debug", name: "Hata Düzeltme Odası", recommendedAgentRole: "game-debugger",
        purpose: "Bildirilmiş hataları yeniden oluşturma adımlarını yaz ve düzeltme sonrası denetimleri belirle.",
        capabilityHints: ["gameplay.debug", "gameplay.replay"],
      },
    ],
  },
];

export function listRoomTemplates(): RoomTemplate[] {
  return TEMPLATES.map((template) => ({
    ...template,
    requiredResources: [...template.requiredResources],
    rooms: template.rooms.map((room) => ({
      ...room,
      capabilityHints: [...room.capabilityHints],
    })),
  }));
}

/** Resolve the newest version, or an explicitly pinned version when requested. */
export function getRoomTemplate(templateId: string, version?: number): RoomTemplate | undefined {
  return listRoomTemplates()
    .filter((item) => item.templateId === templateId && (version === undefined || item.version === version))
    .sort((a, b) => b.version - a.version)[0];
}

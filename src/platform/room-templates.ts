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

export function getRoomTemplate(templateId: string): RoomTemplate | undefined {
  const template = TEMPLATES.find((item) => item.templateId === templateId);
  if (!template) return undefined;
  return listRoomTemplates().find((item) => item.templateId === templateId);
}

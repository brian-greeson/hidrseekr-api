import { randomUUID } from "node:crypto";
import type {
  Coordinate,
  CurseCardDefinition,
  InternalQuestionCardDefinition,
  RegionSnapshot,
} from "./types.js";
import { circleSplitGeometries, halfPlaneGeometries } from "./geo.js";

const noUnlock = {
  type: "none" as const,
  description: "",
  target_coordinate: null,
  target_radius_m: null,
  required_dwell_sec: null,
};

export function buildQuestionDeck(regionSnapshot: RegionSnapshot, start: Coordinate): InternalQuestionCardDefinition[] {
  const eastWest = halfPlaneGeometries(regionSnapshot.play_area, "east-west");
  const northSouth = halfPlaneGeometries(regionSnapshot.play_area, "north-south");
  const central = circleSplitGeometries(regionSnapshot.play_area, start, 800);

  return [
    {
      question_card_id: randomUUID(),
      title: "West Edge",
      prompt: "Are you west of the start line?",
      subtitle: "This narrows the hunt to one side of the play area.",
      unlock_requirement: noUnlock,
      answer_regions: eastWest,
    },
    {
      question_card_id: randomUUID(),
      title: "North Line",
      prompt: "Are you north of the start point?",
      subtitle: "This splits the search area by latitude.",
      unlock_requirement: {
        type: "gps_arrival",
        description: "Reach the start marker before unlocking this question.",
        target_coordinate: start,
        target_radius_m: 60,
        required_dwell_sec: null,
      },
      answer_regions: northSouth,
    },
    {
      question_card_id: randomUUID(),
      title: "Close Orbit",
      prompt: "Are you within 800 meters of the start?",
      subtitle: "This checks whether the hider stayed near the opening point.",
      unlock_requirement: {
        type: "dwell",
        description: "Stand inside the start marker for 20 seconds.",
        target_coordinate: start,
        target_radius_m: 60,
        required_dwell_sec: 20,
      },
      answer_regions: central,
    },
  ];
}

export function buildCurseDeck(): CurseCardDefinition[] {
  return [
    {
      curse_card_id: randomUUID(),
      title: "Detour Dash",
      effect_text: "Seekers must spend 20 seconds inside the marked detour circle.",
      duration_hint: "20s",
    },
    {
      curse_card_id: randomUUID(),
      title: "Freeze Frame",
      effect_text: "Seekers must pause for 15 seconds before moving again.",
      duration_hint: "15s",
    },
    {
      curse_card_id: randomUUID(),
      title: "Double Back",
      effect_text: "Seekers must return to the start zone before continuing.",
      duration_hint: "return",
    },
  ];
}

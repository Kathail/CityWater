import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PipeDefectDiagram } from "./PipeDefectDiagram";

describe("PipeDefectDiagram", () => {
  it("plots PACP observations along the pipe barrel and updates selected defect callout", async () => {
    const user = userEvent.setup();
    render(
      <PipeDefectDiagram
        upstreamMh="MH-100"
        downstreamMh="MH-101"
        lengthSurveyedM={100}
        units="metric"
        observations={[
          {
            distance_m: 62.5,
            code: "BR",
            severity: 5,
            clock_from: 10,
            clock_to: 2,
            remarks: "Crown broken",
          },
          {
            distance_m: 15.0,
            code: "RT",
            severity: 3,
            joint: true,
            remarks: "Fine roots at joint",
          },
        ]}
      />,
    );

    expect(screen.getByRole("img", { name: /2 observations/i })).toBeInTheDocument();
    expect(screen.getByText("MH-100")).toBeInTheDocument();
    expect(screen.getByText("MH-101")).toBeInTheDocument();
    // Sorted first observation (15.0 m RT) is selected by default
    expect(screen.getByText("Fine roots at joint")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /BR at 62\.5 m/i }));
    expect(screen.getByText("Crown broken")).toBeInTheDocument();
    expect(screen.getByText("Grade 5")).toBeInTheDocument();
  });

  it("formats distances in feet when tenant units are imperial", () => {
    render(
      <PipeDefectDiagram
        lengthSurveyedM={100}
        units="imperial"
        observations={[{ distance_m: 50, code: "CR", severity: 2 }]}
      />,
    );
    expect(screen.getByText(/@ 164\.0 ft/)).toBeInTheDocument();
  });
});

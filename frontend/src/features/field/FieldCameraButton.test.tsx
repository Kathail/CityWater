import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldCameraButton } from "./FieldCameraButton";

describe("FieldCameraButton", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes rear-camera file inputs and stamps before/after GPS, address, and asset ID metadata", async () => {
    const fetchMock = vi.fn().mockImplementation(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 501,
            kind: "photo",
            s3_key: "t1/wo/photo.jpg",
            content_type: "image/jpeg",
            original_filename: "before_HYD-042.jpg",
            size_bytes: 1024,
            taken_at: "2026-12-15T16:30:00Z",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const onCaptured = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <FieldCameraButton
          woNumber="WO-2026-0042"
          assetUid="HYD-042"
          address="123 Pine St"
          coords={{ lat: 48.4758, lng: -81.3305 }}
          onCaptured={onCaptured}
        />
      </QueryClientProvider>,
    );

    const beforeInput = screen.getByLabelText("Capture before photo") as HTMLInputElement;
    expect(beforeInput).toHaveAttribute("accept", "image/*");
    expect(beforeInput).toHaveAttribute("capture", "environment");

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], "IMG_001.jpg", {
      type: "image/jpeg",
    });
    fireEvent.change(beforeInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(onCaptured).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/work-orders/WO-2026-0042/attachments",
      expect.objectContaining({ method: "POST" }),
    );
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    const capturedFormData = body as FormData;
    expect(capturedFormData.get("kind")).toBe("photo");
    expect(capturedFormData.get("photo_stage")).toBe("before");
    expect(capturedFormData.get("asset_uid")).toBe("HYD-042");
    expect(capturedFormData.get("address")).toBe("123 Pine St");
    expect(capturedFormData.get("lat")).toBe("48.4758");
    expect(capturedFormData.get("lng")).toBe("-81.3305");

    const uploadedFile = capturedFormData.get("file") as File;
    expect(uploadedFile.name).toMatch(/^before_HYD-042_.*_48\.47580_-81\.33050_123-Pine-St\.jpg$/);
    expect(screen.getByText(/GPS 48\.4758, -81\.3305/)).toBeInTheDocument();
  });
});

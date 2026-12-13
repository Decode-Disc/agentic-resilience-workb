import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { Button } from "@/components/ui/button";

/*
 * `radius-<px>` corners are emitted before Tailwind's `rounded-*` utilities, so a caller's
 * override only takes effect when class merging drops the component's own corner class.
 */

function classesOf(className: string): string[] {
    render(<Button className={className}>Open</Button>);
    return screen.getByRole("button", { name: "Open" }).className.split(" ");
}

test("a caller's theme-scaled corner replaces the button's default corner", () => {
    const classes = classesOf("radius-10");

    expect(classes).toContain("radius-10");
    expect(classes).not.toContain("rounded-control");
});

test("a later rounded utility replaces an earlier theme-scaled corner", () => {
    const classes = classesOf("radius-10 rounded-full");

    expect(classes).toContain("rounded-full");
    expect(classes).not.toContain("radius-10");
});

test("a single-corner override keeps the theme-scaled corner for the others", () => {
    const classes = classesOf("radius-10 rounded-tr-none");

    expect(classes).toEqual(
        expect.arrayContaining(["radius-10", "rounded-tr-none"]),
    );
});

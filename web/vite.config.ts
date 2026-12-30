import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative, so the same build works at a domain root and under
// drydocs.github.io/tholos/app/. Routes live in the URL hash.
export default defineConfig({ base: "./", plugins: [react()] });

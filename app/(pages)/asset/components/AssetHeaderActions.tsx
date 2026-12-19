"use client";

import React, { useState } from "react";
import AssetMapDrawer from "./AssetMapDrawer";

export default function AssetHeaderActions() {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  return (
    <>
      <button
        onClick={() => setIsDrawerOpen(true)}
        className="border border-[#312e81] text-[#312e81] px-4 py-2 rounded-lg hover:bg-[#312e81] hover:text-white transition-colors"
      >
        On Map
      </button>
      <AssetMapDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
      />
    </>
  );
}

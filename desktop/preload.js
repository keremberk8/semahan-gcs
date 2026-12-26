"use strict";

const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld(
  "semahanDesktop",
  Object.freeze({
    isDesktop: true,
    platform: process.platform,
  })
);

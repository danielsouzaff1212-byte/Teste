import * as THREE from 'three';
import { createCarLiveryTexture, createContactShadowTexture } from './textures';
import type { CarConfig, WheelStyle } from './types';

export interface BuiltCar {
  root: THREE.Group;
  tiltGroup: THREE.Group; // Aligns chassis, wheels & contact shadow to real 3D snow/road slope
  bodyGroup: THREE.Group;
  wheels: THREE.Object3D[]; // [FL, FR, RL, RR]
  wheelMounts: THREE.Object3D[]; // [FL, FR, RL, RR] independent vertical suspension pivots
  wheelPivots: THREE.Object3D[]; // [FL, FR] for steering yaw
  wheelBaseY: number[];
  wheelLocalOffsets: Array<{ x: number; z: number }>;
  brakeLightsMat: THREE.MeshStandardMaterial;
  exhaustFlames: THREE.Mesh[];
  headlightSpots: THREE.SpotLight[];
  updateConfig: (config: CarConfig) => void;
  setBrakeLight: (active: boolean) => void;
  setExhaustFlame: (intensity: number) => void;
  dispose: () => void;
}

function buildWheelMesh(
  style: WheelStyle,
  wheelColor: string,
  radius: number,
  width: number,
  tireMat: THREE.Material,
  rimMat: THREE.MeshStandardMaterial,
  caliperMat: THREE.Material
): THREE.Group {
  const wheel = new THREE.Group();

  // Rubber winter tire with tread bevel
  const tireGeo = new THREE.CylinderGeometry(radius, radius, width, 24);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  tire.receiveShadow = true;
  wheel.add(tire);

  // Subtle side-wall ring
  const rimRadius = radius * 0.66;
  const barrelGeo = new THREE.CylinderGeometry(rimRadius, rimRadius, width * 0.92, 20);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, rimMat);
  wheel.add(barrel);

  // Brake disc & caliper peeking inside
  const discGeo = new THREE.CylinderGeometry(rimRadius * 0.72, rimRadius * 0.72, width * 0.16, 16);
  discGeo.rotateZ(Math.PI / 2);
  const discMat = new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.9, roughness: 0.35 });
  const disc = new THREE.Mesh(discGeo, discMat);
  disc.position.x = 0.04;
  wheel.add(disc);

  const caliperGeo = new THREE.BoxGeometry(width * 0.25, radius * 0.26, radius * 0.18);
  const caliper = new THREE.Mesh(caliperGeo, caliperMat);
  caliper.position.set(0.06, radius * 0.28, -radius * 0.18);
  wheel.add(caliper);

  // Wheel face spokes per selected style
  const faceX = width * 0.44;
  const rimFaceMat = rimMat.clone();
  rimFaceMat.color.set(wheelColor);

  if (style === 'turbofan') {
    const fanGeo = new THREE.CylinderGeometry(rimRadius * 0.94, rimRadius * 0.94, 0.04, 18);
    fanGeo.rotateZ(Math.PI / 2);
    const fan = new THREE.Mesh(fanGeo, rimFaceMat);
    fan.position.x = faceX;
    wheel.add(fan);
    const finGeo = new THREE.BoxGeometry(0.06, rimRadius * 0.32, 0.03);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const fin = new THREE.Mesh(finGeo, tireMat);
      fin.position.set(faceX + 0.01, Math.sin(a) * rimRadius * 0.65, Math.cos(a) * rimRadius * 0.65);
      fin.rotation.x = -a + 0.35;
      wheel.add(fin);
    }
  } else {
    const spokeCount = style === 'multispoke' ? 10 : style === 'five_spoke' ? 5 : 6;
    const spokeThick = style === 'five_spoke' ? 0.065 : style === 'beadlock' ? 0.08 : 0.038;
    const spokeGeo = new THREE.BoxGeometry(0.045, rimRadius * 1.78, spokeThick);
    for (let i = 0; i < spokeCount / 2 + (spokeCount % 2 === 0 ? 0 : 0.5); i++) {
      const a = (i / spokeCount) * Math.PI * 2;
      const spoke = new THREE.Mesh(spokeGeo, rimFaceMat);
      spoke.position.x = faceX;
      spoke.rotation.x = a;
      wheel.add(spoke);
    }
    if (style === 'beadlock') {
      const ringGeo = new THREE.TorusGeometry(rimRadius * 0.92, 0.028, 6, 18);
      ringGeo.rotateY(Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, rimFaceMat);
      ring.position.x = faceX + 0.015;
      wheel.add(ring);
    }
  }

  // Center lug cap
  const hubGeo = new THREE.CylinderGeometry(rimRadius * 0.22, rimRadius * 0.25, width * 0.98, 12);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, rimFaceMat);
  wheel.add(hub);

  // Mirror outer rim detail on opposite side so wheel looks solid from all angles
  const innerCap = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.92, rimRadius * 0.92, 0.03, 14).rotateZ(Math.PI / 2), rimFaceMat);
  innerCap.position.x = -width * 0.44;
  wheel.add(innerCap);

  return wheel;
}

export function buildRallyCar(initialConfig: CarConfig, isSoftwareGl: boolean): BuiltCar {
  const root = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const bodyGroup = new THREE.Group();
  tiltGroup.add(bodyGroup);
  root.add(tiltGroup);

  const shadowTex = createContactShadowTexture();
  const shadowGeo = new THREE.PlaneGeometry(3.2, 5.4);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.72,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.position.y = 0.03;
  tiltGroup.add(contactShadow);

  const wheels: THREE.Object3D[] = [];
  const wheelMounts: THREE.Object3D[] = [];
  const wheelPivots: THREE.Object3D[] = [];
  const wheelBaseY: number[] = [];
  const wheelLocalOffsets: Array<{ x: number; z: number }> = [];
  const exhaustFlames: THREE.Mesh[] = [];
  const headlightSpots: THREE.SpotLight[] = [];

  // Shared materials
  const bodyPaintMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    metalness: 0.55,
    roughness: 0.26,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.25,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0e1a2a,
    metalness: 0.2,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    reflectivity: 1.0,
    envMapIntensity: 1.5,
  });
  const trimDarkMat = new THREE.MeshStandardMaterial({
    color: 0x161a22,
    roughness: 0.68,
    metalness: 0.28,
  });
  const metalChromeMat = new THREE.MeshStandardMaterial({
    color: 0xc8d2de,
    roughness: 0.18,
    metalness: 0.94,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x181a1e,
    roughness: 0.9,
    metalness: 0.04,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: initialConfig.wheelColor,
    roughness: 0.28,
    metalness: 0.85,
  });
  const caliperMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.35,
    metalness: 0.4,
  });
  const mudflapMat = new THREE.MeshStandardMaterial({
    color: initialConfig.mudflapColor,
    roughness: 0.72,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  const headlightLensMat = new THREE.MeshStandardMaterial({
    color: 0xfff3c4,
    emissive: 0xffd566,
    emissiveIntensity: 2.2,
    roughness: 0.15,
  });
  const brakeLightsMat = new THREE.MeshStandardMaterial({
    color: 0x991b1b,
    emissive: 0xff1e27,
    emissiveIntensity: 0.7,
    roughness: 0.22,
  });
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffaa33,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  let liveryTex: THREE.CanvasTexture | null = null;
  let dynamicGroup: THREE.Group | null = null;
  let wheelsContainer: THREE.Group | null = null;

  const rebuildGeometry = (cfg: CarConfig) => {
    // Clear previous body & wheel parts
    if (dynamicGroup) {
      dynamicGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      bodyGroup.remove(dynamicGroup);
    }
    if (wheelsContainer) {
      wheelsContainer.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      tiltGroup.remove(wheelsContainer);
    }
    wheels.length = 0;
    wheelMounts.length = 0;
    wheelPivots.length = 0;
    wheelBaseY.length = 0;
    wheelLocalOffsets.length = 0;
    exhaustFlames.length = 0;

    // Remove old spotlights before re-adding
    headlightSpots.forEach((sp) => {
      sp.target.removeFromParent();
      sp.removeFromParent();
    });
    headlightSpots.length = 0;

    dynamicGroup = new THREE.Group();
    wheelsContainer = new THREE.Group();

    // Update livery texture & paint finish
    if (liveryTex) liveryTex.dispose();
    liveryTex = createCarLiveryTexture(cfg.color, cfg.accentColor, cfg.livery, cfg.raceNumber);
    bodyPaintMat.map = liveryTex;
    bodyPaintMat.needsUpdate = true;

    if (cfg.finish === 'matte') {
      bodyPaintMat.metalness = 0.18;
      bodyPaintMat.roughness = 0.68;
      bodyPaintMat.clearcoat = 0.08;
      bodyPaintMat.clearcoatRoughness = 0.55;
    } else if (cfg.finish === 'pearl') {
      bodyPaintMat.metalness = 0.72;
      bodyPaintMat.roughness = 0.18;
      bodyPaintMat.clearcoat = 1.0;
      bodyPaintMat.clearcoatRoughness = 0.05;
      bodyPaintMat.iridescence = 0.45;
      bodyPaintMat.iridescenceIOR = 1.35;
    } else {
      bodyPaintMat.metalness = 0.56;
      bodyPaintMat.roughness = 0.25;
      bodyPaintMat.clearcoat = 1.0;
      bodyPaintMat.clearcoatRoughness = 0.08;
      bodyPaintMat.iridescence = 0.0;
    }

    rimMat.color.set(cfg.wheelColor);
    mudflapMat.color.set(cfg.mudflapColor);
    const hlColor = cfg.headlightColor === 'rally_yellow' ? 0xffd24c : 0xeef6ff;
    headlightLensMat.color.setHex(hlColor);
    headlightLensMat.emissive.setHex(hlColor);

    // Model proportions
    const isGtr = cfg.model === 'alpen_gtr';
    const isRaid = cfg.model === 'tundra_xraid';
    const chassisW = isGtr ? 1.98 : isRaid ? 2.02 : 1.92;
    const chassisL = isGtr ? 4.46 : isRaid ? 4.52 : 4.24;
    const chassisH = isRaid ? 0.62 : isGtr ? 0.46 : 0.52;
    const suspOffset = cfg.suspension === 'low' ? -0.07 : cfg.suspension === 'high' ? 0.12 : 0.03;
    const baseClearance = (isRaid ? 0.44 : 0.31) + suspOffset;
    const wheelRadius = isRaid ? 0.41 : 0.36;
    const wheelWidth = isRaid ? 0.34 : 0.30;

    // 1. Main lower hull with bevels
    const bodyY = baseClearance + chassisH * 0.5;
    const mainHull = new THREE.Mesh(new THREE.BoxGeometry(chassisW, chassisH, chassisL), bodyPaintMat);
    mainHull.position.set(0, bodyY, 0);
    mainHull.castShadow = true;
    mainHull.receiveShadow = true;
    dynamicGroup.add(mainHull);

    // Sculpted side skirts / widebody fenders
    const flareGeo = new THREE.BoxGeometry(chassisW + 0.18, chassisH * 0.56, 1.05);
    const frontFlares = new THREE.Mesh(flareGeo, bodyPaintMat);
    frontFlares.position.set(0, bodyY - 0.04, 1.32);
    frontFlares.castShadow = true;
    const rearFlares = new THREE.Mesh(flareGeo, bodyPaintMat);
    rearFlares.position.set(0, bodyY - 0.04, -1.32);
    rearFlares.castShadow = true;
    dynamicGroup.add(frontFlares, rearFlares);

    // Underbody skid plate & rear diffuser
    const splitter = new THREE.Mesh(new THREE.BoxGeometry(chassisW + 0.06, 0.09, 0.42), trimDarkMat);
    splitter.position.set(0, baseClearance + 0.03, chassisL * 0.5 - 0.08);
    const diffuser = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.92, 0.18, 0.36), trimDarkMat);
    diffuser.position.set(0, baseClearance + 0.08, -chassisL * 0.5 + 0.04);
    dynamicGroup.add(splitter, diffuser);

    // Front grille & intercooler
    const grille = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.62, 0.24, 0.08), trimDarkMat);
    grille.position.set(0, bodyY - 0.06, chassisL * 0.5 + 0.01);
    const intercooler = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.42, 0.16, 0.09), metalChromeMat);
    intercooler.position.set(0, bodyY - 0.12, chassisL * 0.5 + 0.015);
    dynamicGroup.add(grille, intercooler);

    // Sloped hood scoop
    const hoodScoop = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.11, 0.68), isGtr ? trimDarkMat : bodyPaintMat);
    hoodScoop.position.set(0, bodyY + chassisH * 0.5 + 0.04, 1.15);
    hoodScoop.rotation.x = 0.06;
    hoodScoop.castShadow = true;
    dynamicGroup.add(hoodScoop);

    // 2. Cabin / Greenhouse (distinct silhouette per model)
    const cabinL = isGtr ? 1.95 : isRaid ? 2.55 : 2.38;
    const cabinH = isGtr ? 0.46 : isRaid ? 0.58 : 0.52;
    const cabinZ = isGtr ? -0.18 : isRaid ? -0.22 : -0.24;
    const cabinW = chassisW * 0.84;
    const cabinTopY = bodyY + chassisH * 0.5 + cabinH;

    // Extruded profile for sleek angled windshield & rear hatch/fastback
    const shape = new THREE.Shape();
    shape.moveTo(-cabinL * 0.5, 0);
    if (isGtr) {
      shape.lineTo(cabinL * 0.54, 0);
      shape.lineTo(cabinL * 0.18, cabinH);
      shape.lineTo(-cabinL * 0.22, cabinH);
    } else if (isRaid) {
      shape.lineTo(cabinL * 0.5, 0);
      shape.lineTo(cabinL * 0.28, cabinH);
      shape.lineTo(-cabinL * 0.44, cabinH);
    } else {
      shape.lineTo(cabinL * 0.52, 0);
      shape.lineTo(cabinL * 0.22, cabinH);
      shape.lineTo(-cabinL * 0.42, cabinH);
    }
    shape.closePath();

    const cabinGeo = new THREE.ExtrudeGeometry(shape, {
      depth: cabinW,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    cabinGeo.translate(0, 0, -cabinW * 0.5);
    cabinGeo.rotateY(-Math.PI / 2); // align along Z axis (+Z forward)
    const cabinMesh = new THREE.Mesh(cabinGeo, bodyPaintMat);
    cabinMesh.position.set(0, bodyY + chassisH * 0.44, cabinZ);
    cabinMesh.castShadow = true;
    dynamicGroup.add(cabinMesh);

    // Tinted glass wrap inset around cabin
    const glassScaleGeo = cabinGeo.clone();
    glassScaleGeo.scale(1.03, 0.72, 0.96);
    const glassWrap = new THREE.Mesh(glassScaleGeo, glassMat);
    glassWrap.position.set(0, bodyY + chassisH * 0.5 + 0.05, cabinZ);
    dynamicGroup.add(glassWrap);

    // Roof air scoop
    const roofScoop = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.5), trimDarkMat);
    roofScoop.position.set(0, cabinTopY + 0.08, cabinZ + 0.15);
    dynamicGroup.add(roofScoop);

    // Side mirrors
    const mirrorGeo = new THREE.BoxGeometry(0.24, 0.11, 0.18);
    const mirrorL = new THREE.Mesh(mirrorGeo, trimDarkMat);
    mirrorL.position.set(-chassisW * 0.52, bodyY + chassisH * 0.5 + 0.16, cabinZ + 0.55);
    const mirrorR = new THREE.Mesh(mirrorGeo, trimDarkMat);
    mirrorR.position.set(chassisW * 0.52, bodyY + chassisH * 0.5 + 0.16, cabinZ + 0.55);
    dynamicGroup.add(mirrorL, mirrorR);

    // 3. Optional Rally Roof LED Light Bar / Rally Pod
    if (cfg.roofLightBar) {
      const barHousing = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.12, 0.2), trimDarkMat);
      barHousing.position.set(0, cabinTopY + 0.12, cabinZ + 0.55);
      barHousing.castShadow = true;
      dynamicGroup.add(barHousing);
      const podGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.06, 12);
      podGeo.rotateX(Math.PI / 2);
      for (let i = -2; i <= 2; i++) {
        const pod = new THREE.Mesh(podGeo, headlightLensMat);
        pod.position.set(i * 0.22, cabinTopY + 0.12, cabinZ + 0.65);
        dynamicGroup.add(pod);
      }
    }

    // Extra twin hood rally lamps on Tundra / RS4
    const rallyPodGeo = new THREE.CylinderGeometry(0.11, 0.12, 0.12, 12);
    rallyPodGeo.rotateX(Math.PI / 2);
    for (const sx of [-0.34, 0.34]) {
      const lamp = new THREE.Mesh(rallyPodGeo, headlightLensMat);
      lamp.position.set(sx, bodyY + 0.12, chassisL * 0.5 + 0.08);
      dynamicGroup.add(lamp);
    }

    // Headlights & Taillights
    const hlGeo = new THREE.BoxGeometry(0.42, 0.14, 0.08);
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(hlGeo, headlightLensMat);
      hl.position.set(side * (chassisW * 0.34), bodyY + 0.08, chassisL * 0.5 + 0.01);
      dynamicGroup.add(hl);

      const tl = new THREE.Mesh(hlGeo, brakeLightsMat);
      tl.position.set(side * (chassisW * 0.34), bodyY + 0.12, -chassisL * 0.5 - 0.01);
      dynamicGroup.add(tl);
    }
    // Center rear light bar accent
    const tlBar = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.42, 0.05, 0.06), brakeLightsMat);
    tlBar.position.set(0, bodyY + 0.12, -chassisL * 0.5 - 0.01);
    dynamicGroup.add(tlBar);

    // Exhaust pipes + backfire flame cones
    const exGeo = new THREE.CylinderGeometry(0.065, 0.075, 0.24, 12);
    exGeo.rotateX(Math.PI / 2);
    const flameGeo = new THREE.ConeGeometry(0.09, 0.52, 8);
    flameGeo.rotateX(-Math.PI / 2);
    for (const sx of [-0.46, 0.46]) {
      const pipe = new THREE.Mesh(exGeo, metalChromeMat);
      pipe.position.set(sx, baseClearance + 0.08, -chassisL * 0.5 - 0.08);
      dynamicGroup.add(pipe);
      const flame = new THREE.Mesh(flameGeo, flameMat);
      flame.position.set(sx, baseClearance + 0.08, -chassisL * 0.5 - 0.36);
      dynamicGroup.add(flame);
      exhaustFlames.push(flame);
    }

    // 4. Spoiler Options
    const rearEdgeZ = -chassisL * 0.5 + 0.22;
    if (cfg.spoiler === 'lip') {
      const lip = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.88, 0.08, 0.22), trimDarkMat);
      lip.position.set(0, bodyY + chassisH * 0.5 + 0.04, rearEdgeZ);
      lip.castShadow = true;
      dynamicGroup.add(lip);
    } else if (cfg.spoiler === 'wrc') {
      const strutGeo = new THREE.BoxGeometry(0.08, 0.52, 0.28);
      for (const sx of [-0.52, 0.52]) {
        const strut = new THREE.Mesh(strutGeo, trimDarkMat);
        strut.position.set(sx, bodyY + chassisH * 0.5 + 0.24, rearEdgeZ + 0.08);
        strut.castShadow = true;
        dynamicGroup.add(strut);
      }
      const blade = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.94, 0.08, 0.38), bodyPaintMat);
      blade.position.set(0, bodyY + chassisH * 0.5 + 0.50, rearEdgeZ - 0.02);
      blade.rotation.x = 0.14;
      blade.castShadow = true;
      dynamicGroup.add(blade);
      const endPlateGeo = new THREE.BoxGeometry(0.05, 0.34, 0.42);
      for (const sx of [-chassisW * 0.47, chassisW * 0.47]) {
        const plate = new THREE.Mesh(endPlateGeo, trimDarkMat);
        plate.position.set(sx, bodyY + chassisH * 0.5 + 0.46, rearEdgeZ - 0.02);
        dynamicGroup.add(plate);
      }
    } else if (cfg.spoiler === 'gt_dual') {
      const strutGeo = new THREE.BoxGeometry(0.07, 0.68, 0.24);
      for (const sx of [-0.46, 0.46]) {
        const strut = new THREE.Mesh(strutGeo, metalChromeMat);
        strut.position.set(sx, bodyY + chassisH * 0.5 + 0.32, rearEdgeZ + 0.06);
        strut.castShadow = true;
        dynamicGroup.add(strut);
      }
      const lowerWing = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 0.96, 0.06, 0.34), trimDarkMat);
      lowerWing.position.set(0, bodyY + chassisH * 0.5 + 0.48, rearEdgeZ);
      lowerWing.rotation.x = 0.12;
      const upperWing = new THREE.Mesh(new THREE.BoxGeometry(chassisW * 1.04, 0.07, 0.38), bodyPaintMat);
      upperWing.position.set(0, bodyY + chassisH * 0.5 + 0.68, rearEdgeZ - 0.12);
      upperWing.rotation.x = 0.18;
      upperWing.castShadow = true;
      dynamicGroup.add(lowerWing, upperWing);
    }

    // 5. Roof rally rack for Tundra X-Raid
    if (isRaid) {
      const railGeo = new THREE.BoxGeometry(0.07, 0.07, 1.35);
      for (const sx of [-0.54, 0.54]) {
        const rail = new THREE.Mesh(railGeo, trimDarkMat);
        rail.position.set(sx, cabinTopY + 0.08, cabinZ - 0.18);
        dynamicGroup.add(rail);
      }
      const spare = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.32, 0.22, 16),
        tireMat
      );
      spare.position.set(0, cabinTopY + 0.14, cabinZ - 0.48);
      dynamicGroup.add(spare);
    }

    // 6. Optional Mudflaps
    if (cfg.mudflaps) {
      const flapGeo = new THREE.BoxGeometry(0.36, 0.32, 0.03);
      for (const sx of [-1, 1]) {
        for (const sz of [0.88, -1.78]) {
          const flap = new THREE.Mesh(flapGeo, mudflapMat);
          flap.position.set(sx * (chassisW * 0.44), baseClearance - 0.02, sz);
          dynamicGroup.add(flap);
        }
      }
    }

    // Real dynamic headlights (only 1 spotlight pair on GPU, skipped on software GL for speed)
    if (!isSoftwareGl) {
      const spot = new THREE.SpotLight(hlColor, 6.5, 42, Math.PI / 5.2, 0.65, 1.4);
      spot.position.set(0, bodyY + 0.2, chassisL * 0.5 + 0.1);
      spot.target.position.set(0, -0.5, chassisL * 0.5 + 22);
      bodyGroup.add(spot, spot.target);
      headlightSpots.push(spot);
    }

    bodyGroup.add(dynamicGroup);

    // 7. Build 4 independent rotating wheels (with front steering pivots)
    const wheelTrackX = chassisW * 0.52;
    const wheelBaseZ = 1.32;
    const wheelCoords: Array<{ x: number; z: number; steer: boolean }> = [
      { x: -wheelTrackX, z: wheelBaseZ, steer: true },
      { x: wheelTrackX, z: wheelBaseZ, steer: true },
      { x: -wheelTrackX, z: -wheelBaseZ, steer: false },
      { x: wheelTrackX, z: -wheelBaseZ, steer: false },
    ];

    wheelCoords.forEach((wc) => {
      const pivot = new THREE.Group();
      pivot.position.set(wc.x, wheelRadius, wc.z);
      const wMesh = buildWheelMesh(cfg.wheelStyle, cfg.wheelColor, wheelRadius, wheelWidth, tireMat, rimMat, caliperMat);
      // Flip left wheels so spokes face outward
      if (wc.x < 0) wMesh.rotation.y = Math.PI;
      pivot.add(wMesh);
      wheelsContainer!.add(pivot);
      wheels.push(wMesh);
      wheelMounts.push(pivot);
      wheelBaseY.push(wheelRadius);
      wheelLocalOffsets.push({ x: wc.x, z: wc.z });
      if (wc.steer) wheelPivots.push(pivot);
    });
    tiltGroup.add(wheelsContainer);
  };

  rebuildGeometry(initialConfig);

  return {
    root,
    tiltGroup,
    bodyGroup,
    wheels,
    wheelMounts,
    wheelPivots,
    wheelBaseY,
    wheelLocalOffsets,
    brakeLightsMat,
    exhaustFlames,
    headlightSpots,
    updateConfig: (cfg: CarConfig) => rebuildGeometry(cfg),
    setBrakeLight: (active: boolean) => {
      brakeLightsMat.emissiveIntensity = active ? 3.2 : 0.65;
    },
    setExhaustFlame: (intensity: number) => {
      flameMat.opacity = Math.max(0, Math.min(0.92, intensity));
      exhaustFlames.forEach((f) => {
        const s = 0.65 + intensity * 0.9;
        f.scale.set(s, s, 0.7 + intensity * 1.1);
      });
    },
    dispose: () => {
      root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      if (liveryTex) liveryTex.dispose();
      shadowTex.dispose();
      shadowMat.dispose();
      bodyPaintMat.dispose();
      glassMat.dispose();
      trimDarkMat.dispose();
      metalChromeMat.dispose();
      tireMat.dispose();
      rimMat.dispose();
      caliperMat.dispose();
      mudflapMat.dispose();
      headlightLensMat.dispose();
      brakeLightsMat.dispose();
      flameMat.dispose();
    },
  };
}

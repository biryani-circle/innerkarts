import * as THREE from 'three';

// Khronos PBR Neutral keeps the saturated team colors that ACES washes out.
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping( vec3 color ) {
    color *= toneMappingExposure;
    float x = min( color.r, min( color.g, color.b ) );
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= offset;
    float peak = max( color.r, max( color.g, color.b ) );
    if ( peak < 0.76 ) return color;
    float d = 0.24;
    float newPeak = 1.0 - d * d / ( peak + d - 0.76 );
    color *= newPeak / peak;
    float g = 1.0 - 1.0 / ( 0.15 * ( peak - newPeak ) + 1.0 );
    return mix( color, vec3( newPeak ), g );
  }`,
);

const VOID = -200;
// Shared by every arena surface. The strength stays at zero until the bake runs.
const baked = {
  arenaMap: { value: null },
  arenaRect: { value: new THREE.Vector4(0, 0, 1, 1) },
  arenaBake: { value: 0 },
};

// Flat, bright surfaces in the exact palette colors. Sun and shadow only shift the
// tone a little, so nothing on the arena turns dark or glossy.
export function arenaMaterial(options = {}) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, toneMapped: false, ...options });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, baked);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vArenaPos; varying vec3 vArenaNormal;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vArenaPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
        vArenaNormal = mat3( modelMatrix ) * normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vArenaPos; varying vec3 vArenaNormal;
        uniform sampler2D arenaMap; uniform vec4 arenaRect; uniform float arenaBake;
        vec2 arenaSample( vec2 p ) { return texture2D( arenaMap, ( p - arenaRect.xy ) / arenaRect.zw ).rg; }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `{
          vec3 n = normalize( vArenaNormal );
          vec3 sum = max( diffuseColor.rgb, vec3( 0.001 ) );
          float lit = dot( reflectedLight.directDiffuse, vec3( 1.0 ) ) / dot( sum, vec3( 1.0 ) ) * PI / 2.0;
          // The bake only knows the highest surface, so it says nothing below a roof.
          // Walls look one step outward, clear of their own top edge.
          vec2 above = arenaSample( vArenaPos.xz + n.xz * 1.2 );
          float open = 1.0 - smoothstep( 0.4, 1.2, above.r - vArenaPos.y );
          // The tunnel stays bright. Shadows elsewhere are a light tint.
          // These are the original's own tones: red and the floor turn warmer in the shade, purple turns deeper.
          float violet = step( diffuseColor.g, diffuseColor.r ) * step( diffuseColor.r, diffuseColor.b );
          vec3 shadow = mix( vec3( 0.92, 0.9, 0.94 ), mix( vec3( 0.68, 0.45, 0.52 ), vec3( 0.5, 0.47, 0.43 ), violet ), open );
          vec3 away = mix( vec3( 0.85, 0.52, 0.6 ), mix( vec3( 0.57, 0.62, 0.45 ), vec3( 0.46, 0.38, 0.55 ), step( 0.4, diffuseColor.g ) ), violet );
          // Walls shade by the way they face. Long shadows down their sides would streak.
          float facing = smoothstep( -0.15, 0.5, dot( normal, directionalLights[ 0 ].direction ) );
          float level = smoothstep( 0.3, 0.7, n.y );
          vec3 tone = mix( mix( away, vec3( 1.0 ), facing ), mix( shadow, vec3( 1.0 ), smoothstep( 0.0, 0.45, lit ) ), level );
          tone += max( 0.0, lit - 1.1 ) * 0.4; // explosions still light the ground
          float contact = mix( 1.0, above.g, open * smoothstep( 0.3, 0.8, n.y ) * arenaBake );
          outgoingLight = diffuseColor.rgb * tone * mix( 0.88, 1.0, contact );
        }
        #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'arena';
  return mat;
}

// The arena is a height field, so one look from above gives stable contact
// shading for the whole map. It runs once and costs two texture reads per pixel.
export function bakeArenaLight(renderer, mesh, bounds) {
  const pad = 12,
    x = bounds.x0 - pad,
    z = bounds.z0 - pad,
    w = bounds.x1 - bounds.x0 + 2 * pad,
    d = bounds.z1 - bounds.z0 + 2 * pad;
  const target = () =>
    new THREE.WebGLRenderTarget(2048, Math.round((2048 * d) / w), {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
  const heights = target(),
    result = target();
  const camera = new THREE.OrthographicCamera(-w / 2, w / 2, d / 2, -d / 2, 1, 300);
  camera.position.set(x + w / 2, 150, z + d / 2);
  camera.up.set(0, 0, -1);
  camera.lookAt(x + w / 2, 0, z + d / 2);
  const depth = new THREE.ShaderMaterial({
    vertexShader:
      'varying float y; void main() { y = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
    fragmentShader: 'varying float y; void main() { gl_FragColor = vec4( y, 0.0, 0.0, 1.0 ); }',
  });
  const clear = new THREE.Mesh(
    new THREE.PlaneGeometry(w * 2, d * 2).rotateX(-Math.PI / 2).translate(camera.position.x, -100, camera.position.z),
    new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: `void main() { gl_FragColor = vec4( ${VOID.toFixed(1)}, 0.0, 0.0, 1.0 ); }`,
    }),
  );
  const ground = new THREE.Scene();
  ground.add(new THREE.Mesh(mesh.geometry, depth), clear);

  const shade = new THREE.ShaderMaterial({
    depthTest: false,
    uniforms: { map: { value: heights.texture }, size: { value: new THREE.Vector2(w, d) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: `varying vec2 vUv; uniform sampler2D map; uniform vec2 size;
      void main() {
        float h = texture2D( map, vUv ).r, sum = 0.0;
        for ( int i = 0; i < 16; i ++ ) {
          float a = float( i ) * 0.3927, horizon = 0.0;
          for ( int j = 1; j <= 8; j ++ ) {
            float r = float( j ) * 1.0;
            float o = texture2D( map, vUv + vec2( cos( a ), sin( a ) ) * r / size ).r - h;
            horizon = max( horizon, smoothstep( 0.4, 2.6, o / r ) * ( 1.0 - r / 9.0 ) );
          }
          sum += horizon;
        }
        gl_FragColor = vec4( h, 1.0 - 0.72 * min( 1.0, sum / 9.0 ), 0.0, 1.0 );
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shade);
  quad.frustumCulled = false;
  const screen = new THREE.Scene();
  screen.add(quad);
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(heights);
  renderer.render(ground, camera);
  renderer.setRenderTarget(result);
  renderer.render(screen, camera);
  renderer.setRenderTarget(previous);
  baked.arenaMap.value = result.texture;
  // Texture rows run from +Z up to -Z
  baked.arenaRect.value.set(x, z + d, w, -d);
  baked.arenaBake.value = 1;
  heights.dispose();
  for (const m of [depth, shade, clear.material]) m.dispose();
  clear.geometry.dispose();
  quad.geometry.dispose();
}

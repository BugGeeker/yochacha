import "vue";
declare module "vue" {
  interface ComponentCustomProperties {
    $t: (value: unknown, params?: Record<string, string | number>) => string;
  }
}

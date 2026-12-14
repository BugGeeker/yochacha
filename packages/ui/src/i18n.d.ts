import "vue";
declare module "vue" {
  interface ComponentCustomProperties {
    $t: (value: unknown) => string;
  }
}

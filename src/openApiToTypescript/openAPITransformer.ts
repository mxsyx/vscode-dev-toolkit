interface OpenAPISpec {
  openapi: string;
  info: any;
  paths: Record<string, PathItem>;
  components?: {
    schemas?: Record<string, Schema>;
  };
}

interface PathItem {
  get?: Operation;
  post?: Operation;
  put?: Operation;
  delete?: Operation;
}

interface Operation {
  summary?: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: {
    content?: {
      "application/json"?: {
        schema?: Schema | Reference;
      };
    };
  };
  responses?: {
    "200"?: {
      content?: {
        "application/json"?: {
          schema?: Schema | Reference;
        };
      };
    };
  };
}

interface Parameter {
  name: string;
  in: "query" | "path" | "header";
  schema?: Schema;
  required?: boolean;
  description?: string;
}

interface Schema {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema | Reference;
  $ref?: string;
  description?: string;
  format?: string;
  required?: string[];
}

interface Reference {
  $ref: string;
}

export class OpenAPITransformer {
  private schemas: Record<string, Schema> = {};

  transform(openAPISpec: OpenAPISpec): string {
    this.schemas = openAPISpec.components?.schemas || {};

    const endpoints: string[] = [];

    // 处理每个路径
    for (const [path, pathItem] of Object.entries(openAPISpec.paths)) {
      const endpointName = this.generateEndpointName(path);

      for (const [method, operation] of Object.entries(pathItem)) {
        if (!operation) continue;

        const endpoint = this.generateEndpoint(
          path,
          method.toUpperCase(),
          operation,
        );
        if (endpoint) {
          endpoints.push(
            `    // ${
              operation.summary || path
            }\n    "${endpointName}": {\n      ${method.toUpperCase()}: {\n${endpoint}\n      }\n    };`,
          );
        }
      }
    }

    return `export interface UntitledEndpoints {\n${endpoints.join("\n")}\n}`;
  }

  private generateEndpointName(path: string): string {
    // 移除开头的/api/，将路径转换为endpoint名称
    return path.replace(/^\/api\//, "").replace(/^\//, "");
  }

  private generateEndpoint(
    path: string,
    method: string,
    operation: Operation,
  ): string {
    const params = this.generateParams(operation.parameters || []);
    const payload = this.generatePayload(operation.requestBody);
    const data = this.generateData(operation.responses?.["200"]);

    return `params: ${params};\n        payload: ${payload};\n        data: ${data};`;
  }

  private generateParams(parameters: Parameter[]): string {
    const queryParams = parameters.filter((p) => p.in === "query");

    const params: string[] = [];
    let hasPaginationParams = false;

    for (const param of queryParams) {
      if (param.name === "pageIndex" || param.name === "pageSize") {
        // 标记存在分页参数
        hasPaginationParams = true;
        continue;
      }

      if (param.name === "lastId") {
        // 移除lastId字段
        continue;
      }

      const type = this.getTypeScriptType(param.schema);
      const optional = param.required ? "" : "?";
      let comment = "";
      if (param.description) {
        if (param.description.includes("\n")) {
          // 多行注释
          const lines = param.description
            .split("\n")
            .filter((line) => line.trim());
          comment = `/**
         * ${lines.join("\n         * ")}
         */
        `;
        } else {
          // 单行注释
          comment = `/** ${param.description} */
        `;
        }
      }

      params.push(`${comment}${param.name}${optional}: ${type};`);
    }

    if (hasPaginationParams && params.length === 0) {
      return "PaginationParams";
    }

    let result = "{\n        ";
    if (params.length > 0) {
      result += params.join("\n        ");
    }

    if (hasPaginationParams) {
      if (params.length > 0) result += "\n        ";
      result += "} & PaginationParams";
    } else {
      result += "}";
    }

    return result;
  }

  private generatePayload(requestBody?: any): string {
    if (!requestBody?.content?.["application/json"]?.schema) {
      return "{}";
    }

    const schema = requestBody.content["application/json"].schema;
    const resolvedSchema = this.resolveSchema(schema);

    if (!resolvedSchema || !resolvedSchema.properties) {
      return "{}";
    }

    const properties = this.generateProperties(resolvedSchema, true);

    // 检查是否包含分页参数
    const hasPaginationParams =
      resolvedSchema.properties.pageIndex && resolvedSchema.properties.pageSize;

    if (hasPaginationParams) {
      // 移除分页参数字段，使用PaginationParams
      const nonPageProperties = properties.filter(
        (prop) => !prop.includes("pageIndex?:") && !prop.includes("pageSize?:"),
      );

      if (nonPageProperties.length === 0) {
        return "PaginationParams";
      }

      return `{\n        ${nonPageProperties.join(
        "\n        ",
      )}\n      } & PaginationParams`;
    }

    return `{\n        ${properties.join("\n        ")}\n      }`;
  }

  private generateData(response200?: any): string {
    if (!response200?.content?.["application/json"]?.schema) {
      return "{}";
    }

    const schema = response200.content["application/json"].schema;
    const resolvedSchema = this.resolveSchema(schema);

    if (!resolvedSchema) {
      return "{}";
    }

    // 检查是否是分页响应
    if (resolvedSchema.properties?.data) {
      const dataSchema = this.resolveSchema(resolvedSchema.properties.data);
      if (dataSchema && dataSchema.properties?.list) {
        // 这是一个分页响应
        const listSchema = this.resolveSchema(dataSchema.properties.list);
        if (listSchema && listSchema.items) {
          const itemSchema = this.resolveSchema(listSchema.items);
          const cleanedItemSchema = this.cleanSchema(itemSchema);
          return cleanedItemSchema
            ? `List<${this.generateTypeDefinition(cleanedItemSchema)}>`
            : "List<any>";
        }
      }
      return dataSchema ? this.generateTypeDefinition(dataSchema) : "{}";
    }

    return this.generateTypeDefinition(resolvedSchema);
  }

  private resolveSchema(schema: Schema | Reference): Schema | null {
    if (!schema) return null;

    if ("$ref" in schema && schema.$ref) {
      const refName = schema.$ref.replace("#/components/schemas/", "");
      return this.schemas[refName] || null;
    }

    return schema;
  }

  private cleanSchema(schema: Schema | null): Schema | null {
    if (!schema || !schema.properties) return schema;

    const cleaned = { ...schema };
    cleaned.properties = { ...schema.properties };

    // 移除isDeleted和syncVersion字段
    delete cleaned.properties.isDeleted;
    delete cleaned.properties.syncVersion;

    return cleaned;
  }

  private generateProperties(
    schema: Schema,
    forPayload: boolean = false,
  ): string[] {
    if (!schema.properties) return [];

    const properties: string[] = [];
    const required = schema.required || [];

    for (const [name, propSchema] of Object.entries(schema.properties)) {
      // 移除不需要的字段
      if (name === "lastId" || name === "isDeleted" || name === "syncVersion") {
        continue;
      }

      const resolvedSchema = this.resolveSchema(propSchema);
      if (!resolvedSchema) continue;

      const type = this.generateTypeDefinition(resolvedSchema);
      const optional = forPayload && !required.includes(name) ? "?" : "";
      let comment = "";
      if (resolvedSchema.description) {
        if (resolvedSchema.description.includes("\n")) {
          // 多行注释
          const lines = resolvedSchema.description
            .split("\n")
            .filter((line) => line.trim());
          comment = `/**\n         * ${lines.join(
            "\n         * ",
          )}\n         */\n        `;
        } else {
          // 单行注释
          comment = `/** ${resolvedSchema.description} */\n        `;
        }
      }

      properties.push(`${comment}${name}${optional}: ${type};`);
    }

    return properties;
  }

  private generateTypeDefinition(schema: Schema | null): string {
    if (!schema) return "any";

    if ("$ref" in schema && schema.$ref) {
      const refName = schema.$ref.replace("#/components/schemas/", "");
      return refName;
    }

    switch (schema.type) {
      case "string":
        return "string";
      case "integer":
      case "number":
        return "number";
      case "boolean":
        return "boolean";
      case "array":
        if (schema.items) {
          const itemSchema = this.resolveSchema(schema.items);
          const itemType = itemSchema
            ? this.generateTypeDefinition(itemSchema)
            : "any";
          return `${itemType}[]`;
        }
        return "any[]";
      case "object":
        if (schema.properties) {
          const properties = this.generateProperties(schema);
          if (properties.length === 0) return "{}";
          return `{\n        ${properties.join("\n        ")}\n      }`;
        }
        return "{}";
      default:
        return "any";
    }
  }

  private getTypeScriptType(schema?: Schema): string {
    if (!schema) return "any";

    switch (schema.type) {
      case "string":
        return "string";
      case "integer":
      case "number":
        return "number";
      case "boolean":
        return "boolean";
      case "array":
        return "any[]";
      case "object":
        return "{}";
      default:
        return "any";
    }
  }
}
